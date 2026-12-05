import type { z } from 'zod'
import type { RelayedProviderChild } from '../../provider-relay/relayed-provider-child'
import { settleRelayedReplay } from '../../provider-relay/relayed-provider-replay-settle'
import type { InitializeResponse, PromptResponse } from '../generated/acp-protocol.generated'
import { settleAcpSessionCall } from '../protocol/acp-session-call'
import { keptAcpSessionStart, type AcpSessionStarted } from '../protocol/acp-session-setup'
import type { KeptAcpSharedPrompt, KeptAcpSharedSessionState } from './acp-shared-server-keep-state'

const SESSION_STARTS = new Set(['session/new', 'session/load', 'session/resume'])

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export type KeptAcpAdoptedPrompt = {
  clientMessageId: string
  commandTurnId?: string
  answered: (
    received?: (response: PromptResponse) => void,
    rejected?: (error: unknown) => void
  ) => Promise<PromptResponse>
}

export type AcpKeptSessionLike = {
  initialize(): Promise<InitializeResponse>
  answerStart<T>(
    method: string,
    params: unknown,
    schema: z.ZodType<T>,
    received?: (response: T) => void
  ): Promise<T> | undefined
  readonly agentExited: boolean
  readonly freshOwed: boolean
  replaySettled(): Promise<void>
  readonly launchOutgrown: boolean | 'pending' | undefined
  readonly owesPrompt: boolean
  readonly replayKey: string
  readonly promptReplayedWhole: boolean
  earlierPrompt(): Promise<PromptResponse>
  earlierPrompts?: () => readonly KeptAcpAdoptedPrompt[]
  openWork(group: string, ended?: boolean): string[]
  releaseOutput(): void
}

export type AdoptedPromptSlot = {
  prompt: KeptAcpSharedPrompt
  providerSessionId: string
  delivered: boolean
  outcome?: { ok: true; value: PromptResponse } | { ok: false; error: unknown }
  onWireResult?: (value: PromptResponse) => void
  onWireError?: (error: unknown) => void
  deferred: ReturnType<typeof Promise.withResolvers<PromptResponse>>
}

function restorableSession(
  saved: KeptAcpSharedSessionState,
  expectedSessionId: string | undefined
): AcpSessionStarted | null {
  const result = isRecord(saved.startResponse) ? saved.startResponse : null
  const models = result && isRecord(result.models) ? result.models : null
  const response =
    result && models && saved.modelId !== null
      ? { ...result, models: { ...models, currentModelId: saved.modelId } }
      : saved.startResponse
  return keptAcpSessionStart(
    { method: saved.startMethod, result: response, sessionId: saved.providerSessionId },
    expectedSessionId
  )
}

export function createKeptSharedLeaseSession(input: {
  child: RelayedProviderChild
  initialize: InitializeResponse
  saved: KeptAcpSharedSessionState
  promptSlots: readonly AdoptedPromptSlot[]
  unclaimedTruncatedThrough?: number
  deliverNotification: (method: string, params: unknown) => void
  onPromptSettled: (requestId: number) => void
  onReleaseOutput: () => void
}): AcpKeptSessionLike {
  const { child, initialize, saved, promptSlots } = input
  let startTaken = false
  const attach = child.attachResult
  const unclaimedTruncated = input.unclaimedTruncatedThrough ?? 0
  const floor = Math.max(attach?.truncatedThrough ?? 0, child.attachedFrom, unclaimedTruncated)
  const firstPrompt = promptSlots[0]?.prompt
  const promptReplayedWhole =
    firstPrompt !== undefined &&
    unclaimedTruncated <= firstPrompt.sentAtSeq &&
    (attach?.outstanding?.some(
      (req) => req.id === firstPrompt.requestId && req.replayedWhole === true
    ) === true ||
      firstPrompt.sentAtSeq >= floor)

  const earlierPrompts = (): readonly KeptAcpAdoptedPrompt[] =>
    promptSlots.map((slot) => ({
      clientMessageId: slot.prompt.clientMessageId,
      ...(slot.prompt.commandTurnId ? { commandTurnId: slot.prompt.commandTurnId } : {}),
      answered: (received, rejected) => {
        if (received) {
          slot.onWireResult = received
        }
        if (rejected) {
          slot.onWireError = rejected
        }
        const promise = slot.deferred.promise
        void promise
          .finally(() => input.onPromptSettled(slot.prompt.requestId))
          .catch(() => undefined)
        return promise
      }
    }))

  return {
    initialize: () => {
      const capabilities = initialize.agentCapabilities
      return Promise.resolve(
        capabilities?.loadSession || capabilities?.sessionCapabilities?.resume
          ? initialize
          : { ...initialize, agentCapabilities: { ...capabilities, loadSession: true } }
      )
    },
    answerStart: <T>(
      method: string,
      params: unknown,
      schema: z.ZodType<T>,
      received?: (response: T) => void
    ): Promise<T> | undefined => {
      if (!SESSION_STARTS.has(method)) {
        return undefined
      }
      const expected =
        isRecord(params) && typeof params.sessionId === 'string' ? params.sessionId : undefined
      const started = startTaken ? null : restorableSession(saved, expected)
      if (!started) {
        return Promise.reject(new Error('agent_kept_running_unrestorable'))
      }
      startTaken = true
      try {
        const answer = settleAcpSessionCall(
          method,
          schema,
          undefined,
          received
        )({ value: started.response })
        for (const { sessionId: updated, update } of saved.updates) {
          if (updated === undefined || updated === started.sessionId) {
            input.deliverNotification('session/update', { sessionId: started.sessionId, update })
          }
        }
        return Promise.resolve(answer)
      } catch (error) {
        return Promise.reject(error)
      }
    },
    get agentExited() {
      return (child.exited ?? child.attachResult?.exit ?? null) !== null
    },
    get freshOwed() {
      return false
    },
    replaySettled: () => settleRelayedReplay(child),
    get launchOutgrown() {
      return child.replayAcked() ? undefined : false
    },
    get owesPrompt() {
      return promptSlots.length > 0
    },
    get replayKey() {
      return `${child.relayId}:${floor}`
    },
    get promptReplayedWhole() {
      return promptReplayedWhole
    },
    earlierPrompt: () =>
      earlierPrompts()[0]?.answered() ??
      Promise.reject(new Error('The message did not reach the agent before Orca restarted')),
    earlierPrompts,
    openWork: (group: string, ended = false): string[] => {
      const fromSaved =
        group === 'task'
          ? saved.openWork.tasks
          : group === 'subagent'
            ? saved.openWork.subagents
            : []
      const endedSet = new Set((attach?.endedWork?.[group] ?? []).flatMap((key) => key[0] ?? []))
      return ended
        ? fromSaved.filter((id) => endedSet.has(id))
        : fromSaved.filter((id) => !endedSet.has(id))
    },
    releaseOutput: input.onReleaseOutput
  }
}
