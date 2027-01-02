import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { codexStopTarget } from './codex-structured-turn-open-wait'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import {
  commitInputDecision,
  StructuredAgentSessionInputNotAdmitted,
  type StructuredAgentSessionAdmitFreshInput
} from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { readCodexAutoSandbox } from '../launch/codex-structured-auto-sandbox'
import {
  isCodexPermissionModeDisallowed,
  resolveCodexPermissionModeForRequirements
} from '../launch/codex-managed-permission-requirements'
import { codexStructuredPermissionPolicy } from '#shared/agent-launch/permissions/codex-permission-policy'
import type { CodexSandboxPolicy } from '../launch/codex-structured-sandbox-policy'

type PermissionHost = Pick<CodexSession, 'readOnly'> & {
  connection: Pick<CodexSession['connection'], 'request'>
  permissions?: CodexSession['permissions']
}

function resolveSessionEffectiveMode(
  session: Pick<CodexSession, 'readOnly' | 'permissions'>,
  mode: AgentChatPermissionChoice
): AgentChatPermissionChoice {
  return session.readOnly
    ? 'ask'
    : resolveCodexPermissionModeForRequirements(mode, session.permissions?.managedRequirements)
}

/** Prepared outside the host serialize so a configuration request never holds up accepting sends. */
export async function prepareCodexTurnPermission(
  session: PermissionHost,
  mode: AgentChatPermissionChoice,
  signal?: AbortSignal
): Promise<void> {
  const state = session.permissions
  if (!state) {
    return
  }
  const auto =
    mode !== 'auto'
      ? undefined
      : state.acquiredMode === 'auto' && state.launchSandboxIntact
        ? state.acquiredSandbox
        : await waitForPromiseWithSignal(readCodexAutoSandbox(session.connection, state), signal)
  signal?.throwIfAborted()
  state.preparedAuto = auto
  state.preparedMode = mode
}

export function codexPermissionRequiresAcquisition(
  session: PermissionHost,
  mode: AgentChatPermissionChoice
): boolean {
  const state = session.permissions
  return (
    mode === 'auto' &&
    !!state &&
    !state.preparedAuto &&
    !(state.acquiredMode === 'auto' && state.launchSandboxIntact)
  )
}

export function codexTurnPermission(
  session: PermissionHost,
  mode: AgentChatPermissionChoice
): { approvalPolicy?: string; approvalsReviewer?: string; sandboxPolicy?: CodexSandboxPolicy } {
  const state = session.permissions
  const effectiveMode = resolveSessionEffectiveMode(session, mode)
  if (effectiveMode === 'own') {
    return {}
  }
  const { sandbox, ...approval } = codexStructuredPermissionPolicy(effectiveMode)
  const sandboxPolicy: CodexSandboxPolicy | undefined =
    sandbox === 'read-only'
      ? { type: 'readOnly' }
      : sandbox === 'danger-full-access'
        ? { type: 'dangerFullAccess' }
        : state?.preparedAuto
  if (effectiveMode === 'auto' && codexPermissionRequiresAcquisition(session, effectiveMode)) {
    throw new Error('Auto policy requires acquisition')
  }
  if (state && sandboxPolicy && effectiveMode !== state.acquiredMode) {
    state.launchSandboxIntact = false
  }
  return { ...approval, ...(sandboxPolicy ? { sandboxPolicy } : {}) }
}

/** Preparation is frame-local; only the final host callback decides and synchronously writes. */
export async function admitCodexTurnPermission(
  session: PermissionHost,
  admit: StructuredAgentSessionAdmitFreshInput | undefined,
  write: (
    permission: ReturnType<typeof codexTurnPermission>,
    body?: AgentJournalMessageItem,
    mode?: AgentChatPermissionChoice
  ) => { response: Promise<unknown> },
  signal?: AbortSignal
): Promise<unknown> {
  let prepared = false
  const enqueue: Parameters<StructuredAgentSessionAdmitFreshInput>[0] = (
    chosen,
    _inheritRunning,
    body
  ) => {
    // A read-only thread's approvals are answered by Orca's allow-list, which sees them only under Ask.
    const mode = resolveSessionEffectiveMode(session, chosen)
    if (mode === 'auto' && !prepared) {
      return { kind: 'prepare' }
    }
    const requiredAcquisition = () => {
      const state = session.permissions
      if (mode === 'own' && state && (state.appliedMode ?? state.acquiredMode) !== 'own') {
        return 'permission' as const
      }
      return codexPermissionRequiresAcquisition(session, mode) ? ('auto' as const) : undefined
    }
    const reason = requiredAcquisition()
    if (reason) {
      return { kind: 'acquire', reason }
    }
    return {
      kind: 'write',
      canWrite: () => {
        const changed = requiredAcquisition()
        if (changed) {
          throw new StructuredAgentSessionInputNotAdmitted(undefined, changed)
        }
        return true
      },
      send: () => write(codexTurnPermission(session, mode), body, mode).response
    }
  }
  for (;;) {
    const admission = admit
      ? await admit(enqueue)
      : commitInputDecision(enqueue(session.permissions?.acquiredMode ?? 'ask', false))
    if (admission.kind === 'prepare') {
      await prepareCodexTurnPermission(session, 'auto', signal)
      prepared = true
      continue
    }
    if (admission.kind === 'acquire') {
      throw new StructuredAgentSessionInputNotAdmitted(undefined, admission.reason)
    }
    return admission.response
  }
}

/** Codex applies a pick when its next turn starts. */
export function codexRunningPermissionMode(
  sessions: ReadonlyMap<string, Pick<CodexSession, 'permissions'>>
): NonNullable<StructuredAgentSessionAdapter['runningPermissionMode']> {
  return (sessionId) => {
    const state = sessions.get(sessionId)?.permissions
    return state && (state.appliedMode ?? state.acquiredMode)
  }
}

export function codexEffectivePermissionMode(
  sessions: ReadonlyMap<string, Pick<CodexSession, 'readOnly' | 'permissions'>>
): NonNullable<StructuredAgentSessionAdapter['effectivePermissionMode']> {
  return (sessionId, mode) => {
    const session = sessions.get(sessionId)
    return session ? resolveSessionEffectiveMode(session, mode) : undefined
  }
}

export function codexNativeResumeRequirement(
  sessions: ReadonlyMap<string, Pick<CodexSession, 'readOnly' | 'permissions'>>
): NonNullable<StructuredAgentSessionAdapter['permissionModeRequiresAcquisition']> {
  const running = codexRunningPermissionMode(sessions)
  return (sessionId, mode) => {
    const session = sessions.get(sessionId)
    const current = running(sessionId)
    const effective = session ? resolveSessionEffectiveMode(session, mode) : mode
    return effective === 'own' && current !== undefined && current !== 'own'
  }
}

export function codexPermissionModeRefusedByPolicy(
  sessions: ReadonlyMap<string, Pick<CodexSession, 'permissions'>>
): NonNullable<StructuredAgentSessionAdapter['permissionModeRefusedByPolicy']> {
  return (sessionId, mode) =>
    isCodexPermissionModeDisallowed(mode, sessions.get(sessionId)?.permissions?.managedRequirements)
}

export function createCodexPermissionTransition(
  sessions: ReadonlyMap<string, CodexSession>,
  controls: {
    cancelTurn: StructuredAgentSessionAdapter['cancelTurn']
    awaitStoppedRequestEnd: (sessionId: string, stoppedAt: number) => Promise<void>
  }
): NonNullable<StructuredAgentSessionAdapter['settlePermissionTransition']> {
  return async (input) => {
    const session = sessions.get(input.sessionId)
    if (!session || session.ended || session.fence !== input.fence) {
      return false
    }
    const effectiveMode = resolveSessionEffectiveMode(session, input.mode)
    if (
      (session.permissions?.appliedMode ?? session.permissions?.acquiredMode) === effectiveMode ||
      codexStopTarget(session) === null
    ) {
      return true
    }
    const stoppedAt = Date.now()
    const result = await waitForPromiseWithSignal(
      controls.cancelTurn({
        sessionId: input.sessionId,
        fence: input.fence,
        stoppedAt
      }),
      input.signal
    )
    if (!result.cancelled && codexStopTarget(session) !== null) {
      return false
    }
    await waitForPromiseWithSignal(
      controls.awaitStoppedRequestEnd(input.sessionId, stoppedAt),
      input.signal
    )
    return (
      sessions.get(input.sessionId) === session &&
      !session.ended &&
      codexStopTarget(session) === null
    )
  }
}
