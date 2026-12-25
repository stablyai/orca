import type { StructuredChatNamingDeps } from './conversation-naming/structured-chat-naming-types'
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
  conversationNameSeed,
  hasConfiguredChatNaming
} from '../../shared/source-control/ai/generation/conversation-name-generation'
import { hasStructuredChatPromptText } from '../../shared/agent-session/requests/structured-agent-session-first-prompt'
import { readAgentSessionContinuationSourceTitle } from '../../shared/agent-session/conversation-context/agent-session-continuation'
import { ownRetainedString } from '../../shared/text/own-retained-string'
import type { StructuredAgentSessionConversationNaming } from './agent-session-wire/host/structured-agent-session-host-types'
import { neverThrowingStructuredAgentSessionLogger } from './agent-session-wire/host/structured-agent-session-logger'
import { keepsAutomaticGeneration } from './conversation-naming/structured-chat-automatic-generation'
import { createStructuredChatProviderNamer } from './conversation-naming/structured-chat-provider-name'

const GENERATION_RETRY_DELAYS_MS = [2000, 4000]
const waitFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
type NamingStore = NonNullable<ReturnType<StructuredChatNamingDeps['getStore']>>
export function createStructuredChatNamingHandler(deps: StructuredChatNamingDeps) {
  const contextId = (chat: AgentSessionRecord) => chat.providerContextBoundary?.operationId ?? null
  const attempted = new Map<string, { context: string | null; title?: string }>()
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
    request.optInCancelled ||=
      request.requiresAgentOptIn && deps.getSettings().nativeChatAutoNameWithAgent !== true
    return (
      !request.optInCancelled &&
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
    settled: (record) => {
      const current = deps.getStore()?.getRecord(record.sessionId)
      if (
        !current ||
        current.conversationName !== undefined ||
        current.conversationNameSource === 'user' ||
        contextId(current) !== contextId(record) ||
        attempted.get(record.sessionId)?.context !== contextId(current)
      ) {
        return null
      }
      return providerNamer.allowAutomaticFallback(current)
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
    work.hasExplicitRequest,
    (record) => {
      const attempt = attempted.get(record.sessionId)
      const ownsTitle =
        attempt?.context === contextId(record) && attempt.title === record.conversationName
      return work.hasPendingNaming(record) || (ownsTitle && !!record.conversationName)
    }
  )
  async function generateName(
    record: AgentSessionRecord,
    firstPrompt: string,
    forName: string,
    retryDelays: readonly number[],
    stillCurrent: () => boolean
  ): Promise<string | null> {
    if (attempted.get(record.sessionId)?.context !== contextId(record)) {
      attempted.set(record.sessionId, { context: contextId(record) })
    }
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
      attempted.set(record.sessionId, { context: contextId(record), title: named.conversationName })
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
    let firstPrompt = await (automatic
      ? deps.readFirstPrompt(record.sessionId, hostStartedAt)
      : deps.readJournalFirstPrompt(record.sessionId))
    firstPrompt = ownRetainedString(clampConversationNameFirstPrompt(firstPrompt))
    if (!hasStructuredChatPromptText(firstPrompt) || !applicable(request)) {
      return null
    }
    if (!automatic) {
      return { ...request, firstPrompt }
    }
    const sourceTitle = readAgentSessionContinuationSourceTitle(firstPrompt)
    const seeded = await store.compareAndSetConversationName(
      record.sessionId,
      sourceTitle ?? conversationNameSeed(firstPrompt),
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
    const settings = deps.getSettings()
    if (nextRequest !== request || !keepsAutomaticGeneration(settings, seeded, !sourceTitle)) {
      return null
    }
    request.requiresAgentOptIn =
      seeded.provider !== 'antigravity' && !hasConfiguredChatNaming(settings.sourceControlAi)
    return request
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
      if (!record || attempted.get(summary.sessionId)?.context === contextId(record)) {
        return
      }
      attempted.set(summary.sessionId, { context: contextId(record) })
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
