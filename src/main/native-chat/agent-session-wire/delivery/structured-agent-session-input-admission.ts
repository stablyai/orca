import type { AgentSessionDispatchOutcome } from '../providers/structured-agent-session-adapter'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { agentMessageHasLocalImages } from '../../agent-images/agent-image-fit-client'

/** Why an unwritten input needs a new child: its permission mode, or tools changed since launch. */
/** `replaced`: the agent ended under this message, which a fresh agent takes as is. */
export type StructuredAgentSessionAcquireReason = 'permission' | 'auto' | 'tools' | 'replaced'

export type StructuredAgentSessionInputAdmission =
  | { kind: 'prepare' }
  | { kind: 'acquire'; reason?: StructuredAgentSessionAcquireReason }
  | { kind: 'sent'; response: Promise<unknown> }

/** The synchronous writer runs under host ordering; its response is awaited outside it. */
export type StructuredAgentSessionAdmitFreshInput = (
  enqueue: (
    mode: AgentChatPermissionChoice,
    inheritRunning: boolean,
    body?: AgentJournalMessageItem
  ) => StructuredAgentSessionInputAdmission,
  signal?: AbortSignal,
  kind?: 'fresh' | 'steer'
) => Promise<StructuredAgentSessionInputAdmission>

export type StructuredAgentSessionAdmitHostInput = (
  enqueue: Parameters<StructuredAgentSessionAdmitFreshInput>[0],
  signal: AbortSignal | undefined,
  prepare: (fence: number) => Promise<AgentJournalMessageItem>,
  kind?: 'fresh' | 'steer',
  prepareImages?: (
    body: AgentJournalMessageItem,
    signal?: AbortSignal
  ) => Promise<AgentJournalMessageItem>
) => ReturnType<StructuredAgentSessionAdmitFreshInput>

export async function admitStructuredAgentSessionHostInput(args: {
  serialize: <T>(run: () => Promise<T>) => Promise<T>
  validate: () => Promise<void>
  prepare?: () => Promise<AgentJournalMessageItem>
  prepareImages?: Parameters<StructuredAgentSessionAdmitHostInput>[4]
  enqueue: Parameters<StructuredAgentSessionAdmitFreshInput>[0]
  attempt: (
    enqueue: Parameters<StructuredAgentSessionAdmitFreshInput>[0],
    body?: AgentJournalMessageItem
  ) => Promise<StructuredAgentSessionInputAdmission>
  signal?: AbortSignal
}): Promise<StructuredAgentSessionInputAdmission> {
  const { serialize, validate, prepare, prepareImages, signal } = args
  let admission: StructuredAgentSessionInputAdmission | undefined
  const enqueue: typeof args.enqueue = (mode, retained, body) => {
    admission = args.enqueue(mode, retained, body)
    return admission
  }
  try {
    const first = await waitForPromiseWithSignal(
      serialize(async () => {
        await validate()
        const body = prepare ? await prepare() : undefined
        if (body && prepareImages && agentMessageHasLocalImages(body)) {
          return { kind: 'fit' as const, body, prepareImages }
        }
        if (prepare) {
          await validate()
        }
        return args.attempt(enqueue, body)
      }),
      signal
    )
    if (first.kind !== 'fit') {
      return first
    }
    const fitted = await first.prepareImages(first.body, signal)
    return await waitForPromiseWithSignal(
      serialize(async () => {
        await validate()
        return args.attempt(enqueue, fitted)
      }),
      signal
    )
  } catch (error) {
    // A provider write that won the race with Stop already owns the input.
    if (admission?.kind === 'sent') {
      return admission
    }
    await validate()
    throw error
  }
}

export type StructuredAgentSessionContinueInput = (
  signal: AbortSignal | undefined,
  rebind: (fence: number) => Promise<void>,
  reason?: StructuredAgentSessionAcquireReason
) => Promise<
  | { kind: 'ready'; isCurrent: () => boolean }
  | { kind: 'failed'; fence: number; outcome: AgentSessionDispatchOutcome }
>

/** Host-local control, never a provider failure or a replay of a possibly written request. */
export class StructuredAgentSessionInputNotAdmitted extends Error {
  constructor(
    readonly outcome?: Extract<AgentSessionDispatchOutcome, { state: 'rejected' }>,
    readonly reason: StructuredAgentSessionAcquireReason = 'auto'
  ) {
    super('input was not admitted')
  }
}

/** Commit provider ownership in the same ordered step that checks the saved choice. */
export async function admitStructuredAgentSessionInput(
  admit: StructuredAgentSessionAdmitFreshInput | undefined,
  commit: () => void
): Promise<void> {
  if (!admit) {
    commit()
    return
  }
  const result = await admit(
    () => {
      commit()
      return { kind: 'sent', response: Promise.resolve() }
    },
    undefined,
    'steer'
  )
  if (result.kind !== 'sent') {
    throw new StructuredAgentSessionInputNotAdmitted(
      undefined,
      result.kind === 'acquire' ? result.reason : 'permission'
    )
  }
  await result.response
}
