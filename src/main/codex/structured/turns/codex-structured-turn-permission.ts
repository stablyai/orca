import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { codexStopTarget } from './codex-structured-turn-open-wait'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import {
  StructuredAgentSessionInputNotAdmitted,
  type StructuredAgentSessionAdmitFreshInput,
  type StructuredAgentSessionInputAdmission
} from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { readCodexAutoSandbox } from '../launch/codex-structured-auto-sandbox'
import { codexStructuredPermissionPolicy } from '../../../../shared/agent-launch/permissions/codex-permission-policy'
import type { CodexSandboxPolicy } from '../launch/codex-structured-sandbox-policy'
import type { CodexDispatchSkillRefresh } from './codex-structured-turn-contract'

type PermissionHost = Pick<CodexSession, 'readOnly'> & {
  connection: Pick<CodexSession['connection'], 'request'>
  permissions?: CodexSession['permissions']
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
  if (mode === 'own') {
    return {}
  }
  const state = session.permissions
  const { sandbox, ...approval } = codexStructuredPermissionPolicy(mode)
  const sandboxPolicy: CodexSandboxPolicy | undefined =
    sandbox === 'read-only'
      ? { type: 'readOnly' }
      : sandbox === 'danger-full-access'
        ? { type: 'dangerFullAccess' }
        : state?.preparedAuto
  if (mode === 'auto' && codexPermissionRequiresAcquisition(session, mode)) {
    throw new Error('Auto policy requires acquisition')
  }
  if (state && sandboxPolicy && mode !== state.acquiredMode) {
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
  ) => Extract<StructuredAgentSessionInputAdmission, { kind: 'sent' }>,
  signal?: AbortSignal,
  skills?: CodexDispatchSkillRefresh
): Promise<unknown> {
  let prepared = false
  let prepareReason: 'auto' | 'skills' | null = null
  const enqueue: Parameters<StructuredAgentSessionAdmitFreshInput>[0] = (
    chosen,
    _inheritRunning,
    body
  ) => {
    // A read-only thread's approvals are answered by Orca's allow-list, which sees them only under Ask.
    const mode = session.readOnly ? 'ask' : chosen
    if (mode === 'auto' && !prepared) {
      prepareReason = 'auto'
      return { kind: 'prepare' }
    }
    if (
      mode === 'own' &&
      session.permissions &&
      (session.permissions.appliedMode ?? session.permissions.acquiredMode) !== 'own'
    ) {
      return { kind: 'acquire', reason: 'permission' }
    }
    if (codexPermissionRequiresAcquisition(session, mode)) {
      return { kind: 'acquire', reason: 'auto' }
    }
    if (skills?.needsRefresh(body)) {
      prepareReason = 'skills'
      return { kind: 'prepare' }
    }
    return write(codexTurnPermission(session, mode), body, mode)
  }
  for (;;) {
    prepareReason = null
    const admission = admit
      ? await admit(enqueue)
      : enqueue(session.permissions?.acquiredMode ?? 'ask', false)
    if (admission.kind === 'prepare') {
      if (prepareReason === 'skills') {
        await skills?.refresh()
      } else {
        await prepareCodexTurnPermission(session, 'auto', signal)
        prepared = true
      }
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
  sessions: ReadonlyMap<string, CodexSession>
): NonNullable<StructuredAgentSessionAdapter['runningPermissionMode']> {
  return (sessionId) => {
    const state = sessions.get(sessionId)?.permissions
    return state && (state.appliedMode ?? state.acquiredMode)
  }
}

export function codexNativeResumeRequirement(
  sessions: ReadonlyMap<string, CodexSession>
): NonNullable<StructuredAgentSessionAdapter['permissionModeRequiresAcquisition']> {
  const running = codexRunningPermissionMode(sessions)
  return (sessionId, mode) => {
    const current = running(sessionId)
    return mode === 'own' && current !== undefined && current !== 'own'
  }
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
    if (
      (session.permissions?.appliedMode ?? session.permissions?.acquiredMode) === input.mode ||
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
