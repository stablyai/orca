import type { StructuredChatNamingDeps } from './conversation-naming/structured-chat-naming-types'
import {
  createStructuredChatNamingFailures,
  type NamingRunFailure
} from './conversation-naming/structured-chat-naming-failures'
import { chatNamingFailure } from '#shared/text-generation/chat-naming-failure-copy'
import {
  createStructuredChatNamingWork,
  type NamingRequest
} from './conversation-naming/structured-chat-naming-work'
import type { StructuredAgentSessionStatusObserverOptions } from './agent-session-wire/observations/structured-agent-session-status-observation'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import {
  clampConversationNameFirstPrompt,
  conversationNameSeed
} from '#shared/source-control/ai/generation/conversation-name-generation'
import { hasStructuredChatPromptText } from '#shared/agent-session/requests/structured-agent-session-first-prompt'
import { readAgentSessionContinuationSourceTitle } from '#shared/agent-session/conversation-context/agent-session-continuation-source-title'
import { ownRetainedString } from '#shared/text/own-retained-string'
import type { StructuredAgentSessionConversationNaming } from './agent-session-wire/host/structured-agent-session-host-types'
import { neverThrowingStructuredAgentSessionLogger } from './agent-session-wire/host/structured-agent-session-logger'
import { keepsAutomaticGeneration } from './conversation-naming/structured-chat-automatic-generation'
import { createStructuredChatProviderNamer } from './conversation-naming/structured-chat-provider-name'
import { sleep } from '#shared/timers/sleep'

const GENERATION_RETRY_DELAYS_MS = [2000, 4000]
type NamingStore = NonNullable<ReturnType<StructuredChatNamingDeps['getStore']>>

const namingContextId = (chat: AgentSessionRecord) =>
  chat.providerContextBoundary?.operationId ?? null

function isEmptyNamingRecord(record: AgentSessionRecord): boolean {
  return (
    record.providerHandleChain !== undefined &&
    record.providerHandleChain.length === 0 &&
    !record.lastTurn &&
    !record.providerContextBoundary &&
    !record.rewind
  )
}

function namingRecordStillCurrent(
  current: AgentSessionRecord | null,
  record: AgentSessionRecord,
  automatic: boolean,
  userNameVersionMatches: boolean
): boolean {
  return (
    current !== null &&
    current.agentCopy === record.agentCopy &&
    userNameVersionMatches &&
    (automatic
      ? current.conversationNameSource !== 'user'
      : current.conversationNameSource === record.conversationNameSource) &&
    current.conversationName === record.conversationName &&
    namingContextId(current) === namingContextId(record)
  )
}

function conversationNameCasOptions(
  record: AgentSessionRecord,
  allowUserSource: boolean,
  expectedUserNameVersion?: number
) {
  const allow = allowUserSource && record.conversationNameSource === 'user'
  if (!allow && expectedUserNameVersion === undefined) {
    return undefined
  }
  return {
    ...(allow ? { allowUserSource: true } : {}),
    ...(expectedUserNameVersion !== undefined ? { expectedUserNameVersion } : {})
  }
}

export function createStructuredChatNamingHandler(deps: StructuredChatNamingDeps) {
  const contextId = namingContextId
  const attempted = new Map<string, string | null>()
  const localUserNameVersions = new Map<string, number>()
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
  const currentUserNameVersion = (store: NamingStore, sessionId: string) =>
    store.userNameVersion?.(sessionId) ?? localUserNameVersions.get(sessionId) ?? 0
  const applicable = (request: NamingRequest) => {
    const store = deps.getStore()
    return (
      !!store &&
      generationStillCurrent(store, request.record, request.automatic, request.userNameVersion) &&
      (!request.automatic || deps.getSettings().nativeChatAutoName !== false)
    )
  }
  const work = createStructuredChatNamingWork({
    applicable,
    prepare,
    execute: async (request, firstPrompt) => {
      // The naming service cannot guarantee a copy's command and account. Keep the local seed.
      if (request.record.agentCopy || !applicable(request)) {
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
        await setName(store, request.record, name, !request.automatic, request.userNameVersion)
      }
    },
    settled: (record) => {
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
    work.hasExplicitRequest
  )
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
        if (stillCurrent()) {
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
    allowUserSource = false,
    expectedUserNameVersion?: number
  ) {
    const named = await store.compareAndSetConversationName(
      record.sessionId,
      name,
      record.conversationName ?? null,
      contextId(record),
      conversationNameCasOptions(record, allowUserSource, expectedUserNameVersion)
    )
    if (named) {
      forget(record.sessionId)
      providerNamer.clearAutomaticFallback(record.sessionId)
      refresh(named.location.workspaceId, named.sessionId)
    }
  }
  const generationStillCurrent = (
    store: NamingStore,
    record: AgentSessionRecord,
    automatic: boolean,
    expectedUserNameVersion?: number
  ) =>
    namingRecordStillCurrent(
      store.getRecord(record.sessionId),
      record,
      automatic,
      expectedUserNameVersion === undefined ||
        currentUserNameVersion(store, record.sessionId) === expectedUserNameVersion
    )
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
      const store = deps.getStore()
      const record = store?.getRecord(summary.sessionId)
      if (record && turnEnded) {
        void providerNamer
          .adoptOwnTitle(record)
          .catch((error: unknown) => warn(record.sessionId, error))
        return
      }
      if (!store || !record || attempted.get(summary.sessionId) === contextId(record)) {
        return
      }
      attempted.set(summary.sessionId, contextId(record))
      work.run(record, true, currentUserNameVersion(store, record.sessionId))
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
      const store = deps.getStore()
      const record = store?.getRecord(sessionId)
      if (
        !store ||
        !record ||
        isEmptyNamingRecord(record) ||
        deps.isBotHomeChat?.(record) === true ||
        deps.canGenerate?.(record) === false
      ) {
        return false
      }
      work.run(record, false, currentUserNameVersion(store, sessionId))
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
      if (applied && changed && write !== 'release') {
        localUserNameVersions.set(sessionId, (localUserNameVersions.get(sessionId) ?? 0) + 1)
      }
      if (applied) {
        forget(sessionId)
        providerNamer.clearAutomaticFallback(sessionId)
      }
      refresh(record.location.workspaceId, sessionId)
      if (applied) {
        onApplied?.(record)
      }
      if (applied && write === 'release' && deps.getSettings().nativeChatAutoName !== false) {
        work.run(record, false, currentUserNameVersion(store, sessionId))
      }
      return { name: record.conversationName ?? null, applied, changed }
    },
    setProviderName: providerNamer.setProviderName
  }
  return Object.assign(observe, naming)
}
