import type {
  StructuredChatNameContext,
  StructuredChatNamingDeps
} from './conversation-naming/structured-chat-naming-types'
import {
  createStructuredChatNamingFailures,
  type NamingRunFailure
} from './conversation-naming/structured-chat-naming-failures'
import { chatNamingFailure } from '../../shared/text-generation/chat-naming-failure-copy'
import {
  createStructuredChatNamingWork,
  type NamingRequest
} from './conversation-naming/structured-chat-naming-work'
import type { StructuredAgentSessionStatusObserverOptions } from './agent-session-wire/observations/structured-agent-session-status-observation'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionStatusSummary } from '../../shared/agent-session/agent-session-wire'
import {
  clampConversationNameFirstPrompt,
  conversationNameSeed
} from '../../shared/source-control/ai/generation/conversation-name-generation'
import { hasStructuredChatPromptText } from '../../shared/agent-session/requests/structured-agent-session-first-prompt'
import { readAgentSessionContinuationSourceTitle } from '../../shared/agent-session/conversation-context/agent-session-continuation-source-title'
import { ownRetainedString } from '../../shared/text/own-retained-string'
import type { StructuredAgentSessionConversationNaming } from './agent-session-wire/host/structured-agent-session-host-types'
import { neverThrowingStructuredAgentSessionLogger } from './agent-session-wire/host/structured-agent-session-logger'
import {
  canGenerateChatName,
  keepsAutomaticGeneration
} from './conversation-naming/structured-chat-automatic-generation'
import { createStructuredChatProviderNamer } from './conversation-naming/structured-chat-provider-name'
import { sleep } from '#shared/timers/sleep'

const GENERATION_RETRY_DELAYS_MS = [2000, 4000]
const AUTO_REFINE_USER_MESSAGE_CHECKPOINTS = [2, 5] as const

const contextId = (chat: AgentSessionRecord) => chat.providerContextBoundary?.operationId ?? null

function fallbackCandidate(
  deps: StructuredChatNamingDeps,
  record: AgentSessionRecord,
  attempted: Map<string, string | null>
) {
  const current = deps.getStore()?.getRecord(record.sessionId)
  if (
    !current ||
    current.conversationName !== undefined ||
    current.conversationNameSource === 'user' ||
    contextId(current) !== contextId(record) ||
    attempted.get(record.sessionId) !== contextId(current)
  ) {
    return null
  }
  return current
}

function refinementCandidate(deps: StructuredChatNamingDeps, record: AgentSessionRecord) {
  const current = deps.getStore()?.getRecord(record.sessionId)
  if (current && contextId(current) === contextId(record) && canAutoRefine(deps, current)) {
    return current
  }
  return undefined
}

function nextRefinementCheckpoint(
  userMessageCount: number,
  lastRefinedCount: number
): number | null {
  let target: number | null = null
  for (const checkpoint of AUTO_REFINE_USER_MESSAGE_CHECKPOINTS) {
    if (userMessageCount >= checkpoint && checkpoint > lastRefinedCount) {
      target = checkpoint
    }
  }
  return target
}

function canAutoRefine(deps: StructuredChatNamingDeps, record: AgentSessionRecord): boolean {
  return (
    Boolean(deps.readNamingContext) &&
    record.conversationName !== undefined &&
    record.conversationNameSource !== 'user' &&
    deps.getSettings().nativeChatAutoName !== false &&
    !deps.isWorkerChat?.(record) &&
    !deps.isBotHomeChat?.(record) &&
    (Boolean(record.providerContextBoundary) || !deps.workerTaskTitle(record)) &&
    canGenerateChatName(deps.getSettings(), record)
  )
}

async function prepareRefinementRequest(
  deps: StructuredChatNamingDeps,
  request: NamingRequest,
  context: string | null,
  applicable: (req: NamingRequest) => boolean
): Promise<NamingRequest | null> {
  const { record } = request
  if (!canAutoRefine(deps, record)) {
    return null
  }
  const previous = record.conversationNameRefinement
  const lastCount = previous?.context === context ? previous.count : 0
  if (lastCount === AUTO_REFINE_USER_MESSAGE_CHECKPOINTS.at(-1)) {
    return null
  }
  const namingContext = await deps.readNamingContext!(record.sessionId)
  const checkpoint = nextRefinementCheckpoint(namingContext.userMessageCount, lastCount)
  const firstPrompt = ownRetainedString(clampConversationNameFirstPrompt(namingContext.firstPrompt))
  if (
    checkpoint === null ||
    !namingContext.threadContext ||
    !hasStructuredChatPromptText(firstPrompt) ||
    !applicable(request)
  ) {
    return null
  }
  return {
    ...request,
    checkpoint,
    firstPrompt,
    nameContext: {
      threadContext: namingContext.threadContext,
      previousTitle: record.conversationName
    }
  }
}

async function prepareExplicitNamingRequest(
  deps: StructuredChatNamingDeps,
  request: NamingRequest,
  applicable: (req: NamingRequest) => boolean
): Promise<NamingRequest | null> {
  const { record } = request
  const namingContext = deps.readNamingContext
    ? await deps.readNamingContext(record.sessionId)
    : null
  const rawFirst =
    namingContext?.firstPrompt || (await deps.readJournalFirstPrompt(record.sessionId))
  const firstPrompt = ownRetainedString(clampConversationNameFirstPrompt(rawFirst))
  if (!hasStructuredChatPromptText(firstPrompt) || !applicable(request)) {
    return null
  }
  const nameContext: StructuredChatNameContext | undefined = namingContext?.threadContext
    ? { threadContext: namingContext.threadContext, previousTitle: record.conversationName }
    : undefined
  return { ...request, firstPrompt, nameContext }
}

type NamingStore = NonNullable<ReturnType<StructuredChatNamingDeps['getStore']>>
export function createStructuredChatNamingHandler(deps: StructuredChatNamingDeps) {
  const attempted = new Map<string, string | null>()
  const now = deps.now ?? Date.now
  const hostStartedAt = now()
  const logger = neverThrowingStructuredAgentSessionLogger(deps.logger)
  const warn = (sessionId: string, error: unknown) =>
    logger.warn('Chat name generation failed', {
      scope: 'conversation-name',
      sessionId,
      error
    })
  const refresh = (workspaceId: string, sessionId: string) => {
    try {
      deps.onNamed(workspaceId, sessionId)
    } catch (error) {
      warn(sessionId, error)
    }
  }
  const currentContext = (sessionId: string, context: string | null) => {
    const record = deps.getStore()?.getRecord(sessionId)
    return !!record && contextId(record) === context
  }
  const applicable = (request: NamingRequest) => {
    const store = deps.getStore()
    return (
      !!store &&
      generationStillCurrent(store, request.record) &&
      (!request.automatic || deps.getSettings().nativeChatAutoName !== false)
    )
  }
  const work = createStructuredChatNamingWork({
    applicable,
    retryRefinement: (record) => {
      const current = refinementCandidate(deps, record)
      if (current) {
        work.run(current, true, true)
      }
    },
    prepare,
    execute: async (request, firstPrompt) => {
      if (!applicable(request)) {
        return
      }
      const name = await generateName(
        request.record,
        firstPrompt,
        request.record.conversationName ?? '',
        request.automatic && !request.refinement ? GENERATION_RETRY_DELAYS_MS : [],
        () => applicable(request),
        request.nameContext,
        request.refinement === true
      )
      const store = deps.getStore()
      if (name && store && applicable(request)) {
        if (!request.refinement && name === request.record.conversationName) {
          forget(request.record.sessionId)
        } else {
          await setName(store, request.record, name, request.checkpoint)
        }
      }
    },
    settled: (record) => {
      const current = fallbackCandidate(deps, record, attempted)
      return current ? providerNamer.allowAutomaticFallback(current) : null
    },
    changed: (record) => refresh(record.location.workspaceId, record.sessionId),
    warn
  })
  const { failure, failureOutput, forget, fail } = createStructuredChatNamingFailures({
    now,
    contextId,
    currentContext,
    refresh
  })
  const providerNamer = createStructuredChatProviderNamer(
    deps,
    forget,
    refresh,
    work.hasExplicitRequest
  )
  async function generateName(
    record: AgentSessionRecord,
    firstPrompt: string,
    forName: string,
    retryDelays: readonly number[],
    stillCurrent: () => boolean,
    nameContext?: StructuredChatNameContext,
    silentFailure = false
  ): Promise<string | null> {
    if (!silentFailure) {
      attempted.set(record.sessionId, contextId(record))
    }
    for (let attempt = 0; stillCurrent(); attempt += 1) {
      let failure: NamingRunFailure
      try {
        const result = await deps.generate(record, firstPrompt, stillCurrent, nameContext)
        if (!result) {
          return null
        }
        if ('name' in result && result.name) {
          return result.name
        }
        failure = 'error' in result ? result : chatNamingFailure('noName')
      } catch {
        // The exception can quote the prompt or agent output; the log keeps only this fixed line.
        logger.warn('Chat name generation failed', { scope: 'conversation-name' })
        failure = chatNamingFailure('agentNotRun')
      }
      if (!stillCurrent()) {
        return null
      }
      const delay = retryDelays[attempt]
      if (delay === undefined) {
        if (!silentFailure && stillCurrent()) {
          fail(record, forName, failure)
        }
        return null
      }
      await (deps.wait ?? sleep)(delay)
      if (!stillCurrent()) {
        return null
      }
    }
    return null
  }
  async function setName(
    store: NamingStore,
    record: AgentSessionRecord,
    name: string,
    checkpoint?: number
  ) {
    const named = await store.compareAndSetConversationName(
      record.sessionId,
      name,
      record.conversationName ?? null,
      contextId(record),
      checkpoint ? { context: contextId(record), count: checkpoint } : undefined
    )
    if (named) {
      forget(record.sessionId)
      providerNamer.clearAutomaticFallback(record.sessionId)
      refresh(named.location.workspaceId, named.sessionId)
    }
  }
  const generationStillCurrent = (store: NamingStore, record: AgentSessionRecord) => {
    const current = store.getRecord(record.sessionId)
    return (
      current !== null &&
      current.conversationNameSource !== 'user' &&
      current.conversationName === record.conversationName &&
      contextId(current) === contextId(record)
    )
  }
  async function prepare(
    request: NamingRequest,
    desiredRequest: () => NamingRequest | undefined
  ): Promise<NamingRequest | null> {
    const store = deps.getStore()
    if (!store || desiredRequest() !== request || !applicable(request)) {
      return null
    }
    const { record, automatic, refinement } = request
    if (refinement) {
      return prepareRefinementRequest(deps, request, contextId(record), applicable)
    }
    if (automatic && record.conversationName !== undefined) {
      return null
    }
    const workerTask =
      automatic && !record.providerContextBoundary ? deps.workerTaskTitle(record) : null
    if (workerTask) {
      if (workerTask.title) {
        await setName(store, record, workerTask.title)
      }
      return null
    }
    if (!automatic) {
      return prepareExplicitNamingRequest(deps, request, applicable)
    }
    let firstPrompt = await deps.readFirstPrompt(record.sessionId, hostStartedAt)
    firstPrompt = ownRetainedString(clampConversationNameFirstPrompt(firstPrompt))
    if (!hasStructuredChatPromptText(firstPrompt) || !applicable(request)) {
      return null
    }
    const seeded = await store.compareAndSetConversationName(
      record.sessionId,
      readAgentSessionContinuationSourceTitle(firstPrompt) ?? conversationNameSeed(firstPrompt),
      null,
      contextId(record)
    )
    if (!seeded?.conversationName) {
      return null
    }
    providerNamer.clearAutomaticFallback(seeded.sessionId)
    request.record = seeded
    request.firstPrompt = firstPrompt
    refresh(seeded.location.workspaceId, seeded.sessionId)
    const nextRequest = desiredRequest()
    if (nextRequest && nextRequest !== request && !nextRequest.automatic) {
      return { ...nextRequest, record: seeded }
    }
    return nextRequest === request && keepsAutomaticGeneration(deps.getSettings(), request.record)
      ? request
      : null
  }
  const observe = (
    summary: AgentSessionStatusSummary,
    options: StructuredAgentSessionStatusObserverOptions
  ): void => {
    const turnEnded =
      summary.status === 'idle' &&
      options.previousStatus !== undefined &&
      options.previousStatus !== 'idle'
    if (
      options.replay ||
      options.firstInputSubmissionKey === null ||
      (summary.status !== 'working' && !turnEnded)
    ) {
      return
    }
    try {
      const record = deps.getStore()?.getRecord(summary.sessionId)
      if (record && turnEnded) {
        void providerNamer
          .adoptOwnTitle(record)
          .catch((error: unknown) => warn(record.sessionId, error))
          .then(() => {
            const current = refinementCandidate(deps, record)
            if (current) {
              work.run(current, true, true)
            }
          })
          .catch((error: unknown) => warn(record.sessionId, error))
        return
      }
      if (!record || attempted.get(summary.sessionId) === contextId(record)) {
        return
      }
      attempted.set(summary.sessionId, contextId(record))
      work.run(record, true)
    } catch (error) {
      warn(summary.sessionId, error)
    }
  }
  const naming: StructuredAgentSessionConversationNaming = {
    publishName: refresh,
    activeSessionIds: work.activeSessionIds,
    failure,
    failureOutput,
    regenerate: (sessionId) => {
      const record = deps.getStore()?.getRecord(sessionId)
      if (!record) {
        return false
      }
      work.run(record, false)
      return true
    },
    setUserName: async (sessionId, name, write, onApplied, expectation) => {
      const store = deps.getStore()
      if (!store?.getRecord(sessionId)) {
        return null
      }
      const { record, applied, changed } = await store.setUserConversationName(
        sessionId,
        name,
        write,
        expectation
      )
      if (applied) {
        forget(sessionId)
        providerNamer.clearAutomaticFallback(sessionId)
      }
      refresh(record.location.workspaceId, sessionId)
      if (applied) {
        onApplied?.(record)
      }
      if (applied && write === 'release' && deps.getSettings().nativeChatAutoName !== false) {
        work.run(record, false)
      }
      return { name: record.conversationName ?? null, applied, changed }
    },
    setProviderName: providerNamer.setProviderName
  }
  return Object.assign(observe, naming)
}
