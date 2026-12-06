import type {
  StructuredChatNameGeneration,
  StructuredChatNamingDeps
} from './conversation-naming/structured-chat-naming-types'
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
import { DEFAULT_SOURCE_CONTROL_ACTION_COMMAND_TEMPLATES } from '../../shared/source-control/ai/recipes/source-control-ai-actions'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'

const GENERATION_RETRY_DELAYS_MS = [2000, 4000]
const NAMING_ERROR_LIMIT = 1024
const FAILURE_OUTPUT_ENTRIES = 32
function keepsAutomaticGeneration(
  settings: Pick<GlobalSettings, 'sourceControlAi' | 'antigravityChatNaming'>,
  record: AgentSessionRecord
): boolean {
  if (record.provider === 'antigravity' && settings.antigravityChatNaming === true) {
    return true
  }
  const recipe = settings.sourceControlAi?.actions?.conversationName
  return (
    !!recipe &&
    (recipe.agentId !== undefined ||
      recipe.agentArgs !== undefined ||
      (recipe.commandInputTemplate !== undefined &&
        recipe.commandInputTemplate !==
          DEFAULT_SOURCE_CONTROL_ACTION_COMMAND_TEMPLATES.conversationName))
  )
}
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
  // Retain diagnostics locally without publishing or persisting them.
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
      generationStillCurrent(store, request.record) &&
      (!request.automatic || deps.getSettings().nativeChatAutoName !== false)
    )
  }
  const work = createStructuredChatNamingWork({
    applicable,
    prepare,
    execute: async (request, firstPrompt) => {
      if (!applicable(request)) {
        return
      }
      const name = await generateName(
        request.record,
        firstPrompt,
        request.record.conversationName ?? '',
        request.automatic ? GENERATION_RETRY_DELAYS_MS : [],
        () => applicable(request)
      )
      const store = deps.getStore()
      if (name && store && applicable(request)) {
        await setName(store, request.record, name)
      }
    },
    changed: (record) => refresh(record.location.workspaceId, record.sessionId),
    warn
  })
  const failure = (sessionId: string) => {
    const entry = failures.get(sessionId)
    return entry && currentContext(sessionId, entry.context) ? entry.failure : undefined
  }
  const forget = (sessionId: string) => {
    failures.delete(sessionId)
    failureOutputs.delete(sessionId)
  }
  const fail = (record: AgentSessionRecord, forName: string, failure: NamingRunFailure) => {
    const message = sliceAtCodeUnitLimit(failure.error, NAMING_ERROR_LIMIT)
    // Distinguish actual failures even when their short messages are identical.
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
    const named = await store.compareAndSetConversationName(
      record.sessionId,
      name,
      record.conversationName ?? null,
      contextId(record)
    )
    if (named) {
      forget(record.sessionId)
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
    stillDesired: () => boolean
  ): Promise<NamingRequest | null> {
    const store = deps.getStore()
    if (!store || !stillDesired() || !applicable(request)) {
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
    if (!hasStructuredChatPromptText(firstPrompt) || !stillDesired() || !applicable(request)) {
      return null
    }
    if (!automatic) {
      return { ...request, firstPrompt }
    }
    // Seeding is independent of the expensive execution owner.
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
    return keepsAutomaticGeneration(deps.getSettings(), request.record) ? request : null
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
      if (!record) {
        return false
      }
      work.run(record, false)
      return true
    },
    // Not a job: a pending generation must not swallow the user's rename. The record's 'user'
    // source is what makes that generation's later write refuse.
    setUserName: async (sessionId, name, write, onApplied) => {
      const store = deps.getStore()
      if (!store?.getRecord(sessionId)) {
        return null
      }
      const { record, applied } = await store.setUserConversationName(sessionId, name, write)
      if (applied) {
        forget(sessionId)
      }
      refresh(record.location.workspaceId, sessionId)
      if (applied) {
        onApplied?.(record)
      }
      // A released name is earned back from the chat's content, as any chat's is.
      if (applied && write === 'release' && deps.getSettings().nativeChatAutoName !== false) {
        work.run(record, false)
      }
      return { name: record.conversationName ?? null, applied }
    }
  }
  return Object.assign(observe, naming)
}
