import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { SubmissionRejectionFact } from '#shared/agent-session/failures/agent-session-failure'
import type {
  StructuredAgentSessionProviderOpenInput,
  StructuredAgentSessionProviderOpenResult
} from '../../../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'
import type { StructuredAgentSessionSetOptionInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { isAutoPermissionOmitted } from '../../launch/acp-launch-permission-modes'
import { acpRunningPermission } from '../../options/acp-live-permission-mode'
import { AcpAgentError } from '../../transport/acp-errors'
import { acpAuthenticationRequired, acpSignInRequiredFailure } from '../../turns/acp-prompt-failure'
import type { AcpStructuredSession } from '../acp-structured-session-contract'

export type AcpStructuredChild = Pick<
  AcpStructuredSession,
  | 'events'
  | 'sessionId'
  | 'fence'
  | 'acquisitionGeneration'
  | 'spec'
  | 'cwd'
  | 'visualsScratchFolder'
  | 'backgroundTaskStop'
  | 'orcaCliCommand'
  | 'windowsPathext'
  | 'hasActiveWorkerDispatch'
  | 'permissionModes'
  | 'permission'
  | 'launchArgsGrantFullAccess'
  | 'endedBeforeAcquire'
  | 'connection'
  | 'closeRequested'
  | 'failureClose'
  | 'resetReads'
  | 'journalClosed'
  | 'historyCatchUp'
  | 'resumeCursor'
  | 'persistedResumeCursor'
  | 'resumeCursorWriteRevision'
  | 'resumeCursorWrite'
  | 'syncResumeCursor'
  | 'ended'
  | 'exitObservedAt'
> & {
  lane: AcpStructuredSession['lane'] | null
  turns: AcpStructuredSession['turns'] | null
  options: AcpStructuredSession['options']
  prompts: AcpStructuredSession['prompts']
  childStops?: AcpStructuredSession['childStops']
  helperBackgroundCommand?: () => { running: boolean; endedAt?: number } | undefined
  unbindReadingControl?: () => void
  open: (
    signal: AbortSignal,
    options?: Pick<
      StructuredAgentSessionProviderOpenInput,
      'allowAutoFallback' | 'onStartingMcpServers'
    >
  ) => Promise<StructuredAgentSessionProviderOpenResult>
  autoUnavailableByPolicy?: boolean
  resumed?: boolean
  /** True once an unpooled child's login was retired (e.g. account switch or direct-login change). */
  loginInvalidated?: boolean
  /** True once an unpooled child's auth config was retired (`scope === 'auth'`). */
  authRetired?: boolean
  /** OpenCode 2.3.1+ background compaction setting applied at spawn (absent for kept reattaches). */
  backgroundCompactionApplied?: boolean
  closing?: Promise<boolean>
  releaseSpawnWindow?: () => void
  dispose: () => void
}

export function readWindowsPathext(env: Readonly<Record<string, string>>): string | undefined {
  return Object.entries(env).find(([key]) => key.toUpperCase() === 'PATHEXT')?.[1]
}

export function acpSpawnedChildFields(
  launch: {
    visualsScratchFolder?: string
    backgroundCompactionApplied?: boolean
    backgroundTaskStop?: AcpStructuredChild['backgroundTaskStop']
  },
  kept: { bridgeDir?: string } | null | undefined,
  spec?: Pick<AcpStructuredSession['spec'], 'restoreBackgroundTaskStop'>
): Pick<
  AcpStructuredChild,
  'visualsScratchFolder' | 'backgroundCompactionApplied' | 'backgroundTaskStop'
> {
  const backgroundTaskStop = kept
    ? kept.bridgeDir && spec?.restoreBackgroundTaskStop
      ? spec.restoreBackgroundTaskStop(kept.bridgeDir)
      : undefined
    : launch.backgroundTaskStop
  return {
    ...(launch.visualsScratchFolder ? { visualsScratchFolder: launch.visualsScratchFolder } : {}),
    ...(!kept && launch.backgroundCompactionApplied !== undefined
      ? { backgroundCompactionApplied: launch.backgroundCompactionApplied }
      : {}),
    ...(backgroundTaskStop ? { backgroundTaskStop } : {})
  }
}

export function isAcpReadySession(
  session: AcpStructuredChild | null | undefined
): session is AcpStructuredSession & AcpStructuredChild {
  return session != null && session.lane !== null && session.turns !== null
}

/** A fresh child keeps a session loss its agent can only recover from by resuming the chat. */
export function acpKeepsSessionAfterLoss(child: AcpStructuredChild, error: Error): boolean {
  return !child.resumed && child.spec.dialect.sessionLossNeedsResume?.(error) === true
}

/** A ready child whose agent takes a send now, reading it with the messages already waiting. */
export function takesSteer(session: AcpStructuredChild | undefined): boolean {
  return isAcpReadySession(session) && session.turns.takesPromptSteer
}

export function acpRunningPermissionMode(
  session: AcpStructuredChild | undefined
): AgentChatPermissionChoice | undefined {
  return isAcpReadySession(session) ? (acpRunningPermission(session) ?? undefined) : undefined
}

export function isAcpPermissionModeRefusedByPolicy(
  session: AcpStructuredChild | undefined,
  mode: AgentChatPermissionChoice
): boolean {
  if (!isAcpReadySession(session) || mode !== 'auto') {
    return false
  }
  if (session.autoUnavailableByPolicy) {
    return true
  }
  const config = session.spec.permissionModeConfig
  const requested = session.permissionModes?.auto ?? config?.values.auto
  return Boolean(
    config?.checkAutoOffered &&
    requested &&
    isAutoPermissionOmitted(
      session.options.configOptions,
      session.options.permissionConfigId(session.permissionModes),
      requested
    )
  )
}

export function canSetAcpOptionWhileIdle(
  session: AcpStructuredChild | undefined,
  input: StructuredAgentSessionSetOptionInput
): boolean {
  return !!(
    session &&
    isAcpReadySession(session) &&
    session.fence === input.fence &&
    session.journalClosed === null &&
    !session.closeRequested &&
    !session.turns.running &&
    input.key === 'model' &&
    session.options.write('model', input.value)?.method === 'config'
  )
}

export function acpStartupFailure(
  session: AcpStructuredChild,
  error: unknown
): SubmissionRejectionFact | undefined {
  if (error instanceof AcpAgentError && acpAuthenticationRequired(session.spec.dialect, error)) {
    // Use the agent's sign-in answer, excluding preceding diagnostic output.
    return acpSignInRequiredFailure(session.spec.dialect, error)
  }
  return undefined
}

export function assertAcpStartingSession(
  session: AcpStructuredChild,
  abandoned: () => boolean
): void {
  if (
    session.ended ||
    session.closeRequested ||
    session.journalClosed !== null ||
    session.connection.exited ||
    session.connection.closed ||
    abandoned()
  ) {
    throw new Error(
      session.connection.stderrTail() || `${session.spec.command} closed while starting`
    )
  }
}
