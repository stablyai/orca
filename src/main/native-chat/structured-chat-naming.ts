import type {
  StructuredChatNameGeneration,
  StructuredChatNamingDeps
} from './conversation-naming/structured-chat-naming-types'
import { chatNamingFailure } from '../../shared/text-generation/chat-naming-failure-copy'
import {
  createStructuredChatNamingWork,
  type NamingRequest
} from './conversation-naming/structured-chat-naming-work'
import {
  startStructuredChatNameRegenerate,
  writeGeneratedConversationName
} from './conversation-naming/structured-chat-naming-regenerate'
import type { StructuredAgentSessionStatusObserverOptions } from './agent-session-wire/observations/structured-agent-session-status-observation'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionStatusSummary } from '../../shared/agent-session/agent-session-wire'
import {
  clampConversationNameFirstPrompt,
  conversationNameSeed
} from '../../shared/source-control/ai/generation/conversation-name-generation'
import { hasStructuredChatPromptText } from '../../shared/agent-session/requests/structured-agent-session-first-prompt'
import { readAgentSessionContinuationSourceTitle } from '../../shared/agent-session/conversation-context/agent-session-continuation'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import {
  formatAgentGenerationFailureOutputForDisplay,
  type AgentGenerationFailureOutput
} from '../text-generation/failures/agent-failure-output'
import type {
  StructuredAgentSessionConversationNaming,
  StructuredChatNamingFailure
} from './agent-session-wire/host/structured-agent-session-host-types'
import { neverThrowingStructuredAgentSessionLogger } from './agent-session-wire/host/structured-agent-session-logger'
import { keepsAutomaticGeneration } from './conversation-naming/structured-chat-automatic-generation'
import { createStructuredChatProviderNamer } from './conversation-naming/structured-chat-provider-name'

const GENERATION_RETRY_DELAYS_MS = [2000, 4000]
const NAMING_ERROR_LIMIT = 1024
const FAILURE_OUTPUT_ENTRIES = 32
const waitFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
type NamingStore = NonNullable<ReturnType<StructuredChatNamingDeps['getStore']>>
type NamingRunFailure = Exclude<StructuredChatNameGeneration, null | { name: string }>
export function createStructuredChatNamingHandler(deps: StructuredChatNamingDeps) {
  const contextId = (chat: AgentSessionRecord) => chat.providerContextBoundary?.operationId ?? null
  const attempted = new Map<string, string | null>()
  const failures = new Map<
    string,
    { context: string | null; failure: StructuredChatNamingFailure }
  >()
  const failureOutputs = new Map<string, AgentGenerationFailureOutput>()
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
      generationStillCurrent(store, request.record, request.automatic) &&
      (!request.automatic || deps.getSettings().nativeChatAutoName !== false)
    )
  }
  const work = createStructuredChatNamingWork({
    applicable,
    prepare,
    execute: async (request, firstPrompt) => {
      const record = request.automatic
        ? request.record
        : deps.getStore()?.getRecord(request.record.sessionId)
      if (!record) {
        return
      }
      const live = { ...request, record }
      if (!applicable(live)) {
        return
      }
      const name = await generateName(
        live.record,
        firstPrompt,
        live.record.conversationName ?? '',
        live.automatic ? GENERATION_RETRY_DELAYS_MS : [],
        () => applicable(live)
      )
      const store = deps.getStore()
      if (name && store && applicable(live)) {
        await setName(store, live.record, name)
      }
    },
    changed: (record) => refresh(record.location.workspaceId, record.sessionId),
    warn
  })
  const failure = (sessionId: string) => {
    const entry = failures.get(sessionId)
    return entry && currentContext(sessionId, entry.context) ? entry.failure : undefined
  }
  const forget = (sessionId: string) => (
    failures.delete(sessionId),
    failureOutputs.delete(sessionId)
  )
  const fail = (record: AgentSessionRecord, forName: string, failure: NamingRunFailure) => {
    const message = sliceAtCodeUnitLimit(failure.error, NAMING_ERROR_LIMIT)
    const failedAt = Math.max(now(), (failures.get(record.sessionId)?.failure.failedAt ?? 0) + 1)
    failures.set(record.sessionId, {
      context: contextId(record),
      failure: { message, failedAt, forName, messageCode: failure.errorCode }
    })
    failureOutputs.delete(record.sessionId)
    if (failure.failureOutput) {
      failureOutputs.set(record.sessionId, failure.failureOutput)
      for (const oldest of failureOutputs.keys()) {
        if (failureOutputs.size <= FAILURE_OUTPUT_ENTRIES) {
          break
        }
        failureOutputs.delete(oldest)
      }
    }
    refresh(record.location.workspaceId, record.sessionId)
  }
  async function generateName(
    record: AgentSessionRecord,
    firstPrompt: string,
    forName: string,
    retryDelays: readonly number[],
    stillCurrent: () => boolean
  ): Promise<string | null> {
    attempted.set(record.sessionId, contextId(record))
    for (let attempt = 0; stillCurrent(); attempt += 1) {
      let failure: NamingRunFailure
      try {
        const result = await deps.generate(record, firstPrompt, stillCurrent)
        if (!result) {
          return null
        }
        if ('name' in result && result.name) {
          return result.name
        }
        failure = 'error' in result ? result : chatNamingFailure('noName')
      } catch (error) {
        warn(record.sessionId, error)
        failure = chatNamingFailure('agentNotRun')
      }
      if (!stillCurrent()) {
        return null
      }
      const delay = retryDelays[attempt]
      if (delay === undefined) {
        if (stillCurrent()) {
          fail(record, forName, failure)
        }
        return null
      }
      await (deps.wait ?? waitFor)(delay)
      if (!stillCurrent()) {
        return null
      }
    }
    return null
  }
  async function setName(store: NamingStore, record: AgentSessionRecord, name: string) {
    const named = await writeGeneratedConversationName({
      store,
      record,
      name,
      contextId: contextId(record)
    })
    if (named) {
      forget(record.sessionId)
      refresh(named.location.workspaceId, named.sessionId)
    }
  }
  const generationStillCurrent = (
    store: NamingStore,
    record: AgentSessionRecord,
    automatic: boolean
  ) => {
    const current = store.getRecord(record.sessionId)
    return (
      current !== null &&
      (!automatic || current.conversationNameSource !== 'user') &&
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
    const { record, automatic } = request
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
    const firstPrompt = clampConversationNameFirstPrompt(
      await (automatic
        ? deps.readFirstPrompt(record.sessionId, hostStartedAt)
        : deps.readJournalFirstPrompt(record.sessionId))
    )
    if (!hasStructuredChatPromptText(firstPrompt) || !applicable(request)) {
      return null
    }
    if (!automatic) {
      return { ...request, firstPrompt }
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
    if (
      options.replay ||
      options.firstInputSubmissionKey === null ||
      summary.status !== 'working'
    ) {
      return
    }
    try {
      const record = deps.getStore()?.getRecord(summary.sessionId)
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
    failureOutput: (sessionId) => {
      const output = failure(sessionId) ? failureOutputs.get(sessionId) : undefined
      return output ? formatAgentGenerationFailureOutputForDisplay(output) : null
    },
    regenerate: (sessionId) => {
      const record = deps.getStore()?.getRecord(sessionId)
      return record ? startStructuredChatNameRegenerate({ record, run: work.run }) : false
    },
    // Not a job: the record's 'user' source makes a later generation write refuse.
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
    setProviderName: createStructuredChatProviderNamer(deps, forget, refresh)
  }
  return Object.assign(observe, naming)
}
