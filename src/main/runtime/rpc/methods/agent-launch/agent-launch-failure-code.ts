import { formatTerminalStartFailure } from '../../../../../shared/terminal/pty/lifecycle/terminal-start-failure'
import { stripAnsiEscapeSequences } from '#shared/terminal/protocol/escape/ansi-escape-sequences'
import { toSafeDisplayBlock } from '#shared/text/display-text-safety'
import { sliceAtCodeUnitLimit } from '../../../../../shared/text/surrogate-safe-text-slice'
import {
  RuntimeLineageError,
  LINEAGE_PARENT_AMBIGUOUS
} from '../../../workspaces/lineage/runtime-lineage-error'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import type { AgentLaunchTarget } from '../../../../../shared/agent-launch/contracts/agent-launch-intent'
import {
  WorktreeCreateCollisionError,
  WORKTREE_CREATE_COLLISION_CODE
} from '../../../../../shared/new-workspace/worktree-create-collision'
import {
  AgentLaunchPaneAlreadyLiveError,
  AGENT_LAUNCH_PANE_ALREADY_LIVE_CODE
} from '../../../../../shared/agent-launch/contracts/agent-launch-pane-already-live'
import {
  AgentLaunchSessionAlreadyExistsError,
  AGENT_LAUNCH_SESSION_ALREADY_EXISTS_CODE
} from '../../../../../shared/agent-launch/contracts/agent-launch-session-already-exists'
import type {
  TerminalSpawnDispatch,
  WorktreeCreateRefusal
} from '../../../../agent-launch/agent-launch-not-started'
import { FolderWorkspaceCreateRefusedError } from '../../../../project-groups/folder-workspace-create-refusal'
import { WorktreeCreateSetupChoiceRefusedError } from '../../../workspaces/creation/worktree-create-setup-choice-refusal'
import { WorktreeCreateAgentRefusedError } from '../../../workspaces/creation/worktree-create-agent-refusal'
import { AgentLaunchSurfaceUnavailableError } from '../../../../agent-launch/agent-launch-surface-refusal'

/** Long enough for every code this path raises, with room for one a later guard adds. */
const LAUNCH_FAILURE_CODE_MAX_LENGTH = 128
/** Refusal text that may name a path as long as Linux's PATH_MAX, after its code. */
const REFUSAL_TEXT_MAX_LENGTH = 4096 + LAUNCH_FAILURE_CODE_MAX_LENGTH

/** The text can be a hook's output; sliced first so stripping stays cheap. */
function recordedErrorText(text: string, maxLength: number): string {
  return toSafeDisplayBlock(stripAnsiEscapeSequences(sliceAtCodeUnitLimit(text, maxLength)))
}

/** Bound error text on ingestion because the ledger is serialized whole per operation.
 * Do not impose the bound in row validation: rejecting a row this build wrote loses the entire store. */
export function agentLaunchFailureCode(error: unknown): string {
  const code =
    error instanceof OrchestrationError ? error.code : error instanceof Error ? error.message : ''
  return recordedErrorText(code, LAUNCH_FAILURE_CODE_MAX_LENGTH) || 'agent_launch_failed'
}

/** Preserve the machine-readable surface refusal reason beside `code` on replay. */
export function agentLaunchFailureReason(error: unknown): string | undefined {
  return error instanceof AgentLaunchSurfaceUnavailableError && error.reason
    ? sliceAtCodeUnitLimit(error.reason, LAUNCH_FAILURE_CODE_MAX_LENGTH)
    : undefined
}

/** A coded refusal's own words, kept beside its code so a replay says the same; bounded likewise. */
export function agentLaunchFailureMessage(
  error: unknown,
  targetKind?: AgentLaunchTarget['kind']
): string | undefined {
  return (
    formatTerminalStartFailure(error) ??
    (error instanceof OrchestrationError ||
    (error instanceof Error && targetKind === 'create-worktree')
      ? recordedErrorText(error.message, REFUSAL_TEXT_MAX_LENGTH)
      : undefined)
  )
}

/** Keep a refused folder's full path or only its code; truncating the path would name a different folder. */
function folderCreateRefusalCode(error: FolderWorkspaceCreateRefusedError): string {
  const { message } = error
  const pathStart = message.indexOf(':')
  return message.length <= REFUSAL_TEXT_MAX_LENGTH || pathStart === -1
    ? message
    : message.slice(0, pathStart)
}

/** Only typed pre-effect refusals prove no effects.
 * Create refusal proves this for any target; reserved-pane/session conflicts prove it only for existing workspaces, since create targets already made theirs. */
export function launchFailureWithoutEffectsCode(
  error: unknown,
  targetKind: AgentLaunchTarget['kind'],
  terminalSpawn: TerminalSpawnDispatch,
  worktreeCreate?: WorktreeCreateRefusal
): string | null {
  if (error instanceof WorktreeCreateCollisionError) {
    return WORKTREE_CREATE_COLLISION_CODE
  }
  if (error instanceof FolderWorkspaceCreateRefusedError) {
    return folderCreateRefusalCode(error)
  }
  // A strict chat can be refused after its requested workspace was created.
  if (error instanceof AgentLaunchSurfaceUnavailableError) {
    if (targetKind !== 'existing' && error.data?.phase !== 'before-effects') {
      return null
    }
    return agentLaunchFailureCode(error)
  }
  if (
    (error instanceof WorktreeCreateSetupChoiceRefusedError ||
      error instanceof WorktreeCreateAgentRefusedError) &&
    targetKind === 'create-worktree'
  ) {
    return agentLaunchFailureCode(error)
  }
  // The unique producer refuses retained cwd lineage before any workspace or agent effects.
  if (
    error instanceof RuntimeLineageError &&
    error.code === LINEAGE_PARENT_AMBIGUOUS &&
    targetKind === 'create-worktree'
  ) {
    return LINEAGE_PARENT_AMBIGUOUS
  }
  if (error instanceof AgentLaunchPaneAlreadyLiveError && targetKind === 'existing') {
    return AGENT_LAUNCH_PANE_ALREADY_LIVE_CODE
  }
  if (error instanceof AgentLaunchSessionAlreadyExistsError && targetKind === 'existing') {
    return AGENT_LAUNCH_SESSION_ALREADY_EXISTS_CODE
  }
  if (terminalSpawn.failedBeforeDispatch(error) && targetKind === 'existing') {
    return agentLaunchFailureCode(error)
  }
  if (worktreeCreate?.refused(error)) {
    return error instanceof Error && 'code' in error && typeof error.code === 'string'
      ? error.code
      : agentLaunchFailureCode(error)
  }
  return null
}
