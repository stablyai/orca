import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { codexStopTarget } from './codex-structured-turn-open-wait'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  isAbortSignalReason,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import {
  agentSessionFailureFact,
  providerDiagnosticOf
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { AgentSessionOptionRejectedError } from '../../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import {
  StructuredAgentSessionInputNotAdmitted,
  type StructuredAgentSessionAdmitFreshInput,
  type StructuredAgentSessionInputAdmission
} from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import {
  readCodexAskPermission,
  readCodexAutoSandbox,
  type CodexTurnPreparedPermission
} from '../launch/codex-structured-auto-sandbox'
import { codexStructuredPermissionPolicy } from '../../../../shared/agent-launch/permissions/codex-permission-policy'
import type { CodexSandboxPolicy } from '../launch/codex-structured-sandbox-policy'

type PermissionHost = Pick<CodexSession, 'readOnly'> & {
  connection: Pick<CodexSession['connection'], 'request'>
  permissions?: CodexSession['permissions']
}

function isAskMode(mode: AgentChatPermissionChoice): boolean {
  return mode === 'ask' || mode === 'accept-edits'
}

/** Prepared outside the host serialize so a configuration request never holds up accepting sends. */
export async function prepareCodexTurnPermission(
  session: PermissionHost,
  mode: AgentChatPermissionChoice,
  signal?: AbortSignal,
  platform: NodeJS.Platform = process.platform
): Promise<void> {
  const state = session.permissions
  if (!state) {
    return
  }
  let auto: CodexTurnPreparedPermission | undefined
  let ask: CodexTurnPreparedPermission | undefined
  if (mode === 'auto') {
    if (state.acquiredMode === 'auto' && state.launchSandboxIntact) {
      auto = state.acquiredPermissionProfile
        ? {
            kind: 'profile',
            permissions: state.acquiredPermissionProfile,
            ...(state.acquiredSandbox ? { reportedSandbox: state.acquiredSandbox } : {})
          }
        : state.preserveThreadPermissionOnAuto
          ? { kind: 'inherit' }
          : state.acquiredSandbox
            ? { kind: 'sandbox', sandboxPolicy: state.acquiredSandbox }
            : undefined
    } else {
      auto = await waitForPromiseWithSignal(
        readCodexAutoSandbox(session.connection, state, platform),
        signal
      )
    }
  } else if (isAskMode(mode)) {
    ask =
      session.readOnly || state.readOnly
        ? { kind: 'sandbox', sandboxPolicy: { type: 'readOnly' } }
        : await waitForPromiseWithSignal(
            readCodexAskPermission(session.connection, state, mode),
            signal
          )
  }
  signal?.throwIfAborted()
  state.preparedAuto = auto
  state.preparedAsk = ask
  state.preparedMode = mode
}

export function codexPermissionRequiresAcquisition(
  session: PermissionHost,
  mode: AgentChatPermissionChoice
): boolean {
  const state = session.permissions
  if (!state) {
    return false
  }
  if (mode === 'auto') {
    return !state.preparedAuto && !(state.acquiredMode === 'auto' && state.launchSandboxIntact)
  }
  if (isAskMode(mode)) {
    if (state.preparedMode === mode) {
      return !state.preparedAsk
    }
    return Boolean(state.acquiredPermissionProfile || state.installedDerivedAsk)
  }
  return false
}

export function codexTurnPermission(
  session: PermissionHost,
  mode: AgentChatPermissionChoice
): {
  approvalPolicy?: string
  approvalsReviewer?: string
  sandboxPolicy?: CodexSandboxPolicy
  permissions?: string
} {
  if (mode === 'own') {
    return {}
  }
  const state = session.permissions
  const { sandbox, ...approval } = codexStructuredPermissionPolicy(mode)
  if (codexPermissionRequiresAcquisition(session, mode)) {
    throw new Error(`${mode === 'auto' ? 'Auto' : 'Ask'} policy requires acquisition`)
  }
  let sandboxPolicy: CodexSandboxPolicy | undefined
  let permissions: string | undefined
  if (sandbox === 'read-only') {
    if (state?.preparedAsk?.kind === 'profile') {
      permissions = state.preparedAsk.permissions
    } else if (state?.preparedAsk?.kind === 'sandbox') {
      sandboxPolicy = state.preparedAsk.sandboxPolicy
    } else {
      sandboxPolicy = { type: 'readOnly' }
    }
  } else if (sandbox === 'danger-full-access') {
    sandboxPolicy = { type: 'dangerFullAccess' }
  } else if (state?.preparedAuto?.kind === 'profile') {
    permissions = state.preparedAuto.permissions
  } else if (state?.preparedAuto?.kind === 'sandbox') {
    sandboxPolicy = state.preparedAuto.sandboxPolicy
  }
  if (state && (sandboxPolicy || permissions) && mode !== state.acquiredMode) {
    state.launchSandboxIntact = false
  }
  return {
    ...approval,
    ...(sandboxPolicy ? { sandboxPolicy } : {}),
    ...(permissions ? { permissions } : {})
  }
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
  signal?: AbortSignal
): Promise<unknown> {
  let preparedFor: AgentChatPermissionChoice | undefined
  let pendingPrepare: AgentChatPermissionChoice | undefined
  const enqueue: Parameters<StructuredAgentSessionAdmitFreshInput>[0] = (
    chosen,
    _inheritRunning,
    body
  ) => {
    // A read-only thread's approvals are answered by Orca's allow-list, which sees them only under Ask.
    const mode = session.readOnly ? 'ask' : chosen
    if ((mode === 'auto' || isAskMode(mode)) && preparedFor !== mode) {
      pendingPrepare = mode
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
      return { kind: 'acquire', reason: mode === 'auto' ? 'auto' : 'permission' }
    }
    return write(codexTurnPermission(session, mode), body, mode)
  }
  for (;;) {
    const admission = admit
      ? await admit(enqueue)
      : enqueue(session.permissions?.acquiredMode ?? 'ask', false)
    if (admission.kind === 'prepare') {
      const target = pendingPrepare ?? 'auto'
      try {
        await prepareCodexTurnPermission(session, target, signal)
      } catch (error) {
        if (
          error instanceof StructuredAgentSessionInputNotAdmitted ||
          isAbortSignalReason(signal, error)
        ) {
          throw error
        }
        throw new AgentSessionOptionRejectedError(
          error,
          'optionRejected',
          agentSessionFailureFact('providerRejected', {
            detail: providerDiagnosticOf(error),
            neverReachedAgent: true
          })
        )
      }
      preparedFor = target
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
    const permissions = sessions.get(sessionId)?.permissions
    if (
      permissions &&
      isAskMode(mode) &&
      permissions.preparedMode !== undefined &&
      isAskMode(permissions.preparedMode) &&
      !permissions.preparedAsk
    ) {
      return true
    }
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
