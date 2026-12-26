import { launchTokenHash } from '../../../../shared/agent-hook-listener/transport/agent-hook-spool'
import { normalizeAgentProviderSession } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { AGY_HOST_SELECTION } from '../../../antigravity/accounts/agy-account-selection'
import type { CodexPaneAccountRecord } from '../../../codex/configuration/homes/codex-pane-account-registry-types'
import { recordTerminalPaneAccount } from '../../../runtime/terminal/identity/terminal-pane-account-registry'
import { resolveLaunchedAgent } from '../../../runtime/terminal/launch/runtime-agent-launch-resolution'
import type { PtySpawnCommitState } from './spawn-commit-assembly'

export function publishSpawnAccount(
  state: Pick<
    PtySpawnCommitState,
    | 'stablePaneOwner'
    | 'args'
    | 'result'
    | 'launchCommand'
    | 'antigravityLaunchAccountId'
    | 'antigravityLaunchSelectionRevision'
    | 'deps'
  >,
  paneKey: string | null,
  resumeArgvDropped: boolean,
  codexRoute: CodexPaneAccountRecord | null,
  launchToken?: string
): void {
  const { args, result, antigravityLaunchAccountId } = state
  if (result.isReattach || state.stablePaneOwner) {
    return
  }
  const provider = resolveLaunchedAgent(state.launchCommand, args.launchAgent)
  const resume =
    !resumeArgvDropped && provider === args.launchAgent
      ? normalizeAgentProviderSession(args.resumeProviderSession)
      : null
  const sessionId =
    resume?.key === (provider === 'antigravity' ? 'conversation_id' : 'session_id')
      ? resume.id
      : undefined
  let accountId: string | null | undefined
  if (
    provider === 'antigravity' &&
    antigravityLaunchAccountId &&
    AGY_HOST_SELECTION.selectionRevision() === state.antigravityLaunchSelectionRevision
  ) {
    accountId = antigravityLaunchAccountId
    state.deps.runtime?.parts.usageLimits.noteAntigravityTerminalLaunched(
      result.id,
      accountId,
      sessionId ?? null
    )
  } else if (provider === 'codex' && codexRoute?.selectionKey === 'host') {
    accountId = codexRoute.accountId
  }
  // A fresh incarnation replaces any old binding. Claude ownership comes from its transcript.
  if (paneKey && result.incarnationId) {
    recordTerminalPaneAccount(
      result.id,
      (provider === 'codex' || provider === 'antigravity') && accountId !== undefined
        ? {
            provider,
            paneKey,
            incarnationId: result.incarnationId,
            accountId,
            launchTokenHash: launchTokenHash(launchToken) ?? undefined,
            sessionId
          }
        : null
    )
  }
}
