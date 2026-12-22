import { agyProfileRoutingEnabled } from '../../../../shared/shell/launch/agents/agy-shell-function'
import { launchTokenHash } from '../../../../shared/agent-hook-listener/transport/agent-hook-spool'
import { normalizeAgentProviderSession } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'
import type { CodexPaneAccountRecord } from '../../../codex/configuration/homes/codex-pane-account-registry-types'
import { matchTerminalPaneAccount } from '../../../runtime/terminal/identity/terminal-pane-account-match'
import {
  peekTerminalPaneAccount,
  recordTerminalPaneAccount
} from '../../../runtime/terminal/identity/terminal-pane-account-registry'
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
  > & {
    routedAgy?: boolean
    deps: Omit<PtySpawnCommitState['deps'], 'runtime'> & {
      runtime?: Pick<
        NonNullable<PtySpawnCommitState['deps']['runtime']>,
        'noteAntigravityTerminalLaunched'
      >
    }
  },
  paneKey: string | null,
  resumeArgvDropped: boolean,
  codexRoute: CodexPaneAccountRecord | null,
  launchToken?: string
): void {
  const { args, result, antigravityLaunchAccountId } = state
  const isolatedAgy = agyProfileRoutingEnabled()
  if (result.isReattach || state.stablePaneOwner) {
    if (isolatedAgy && paneKey && result.isReattach && !args.connectionId) {
      const saved = peekTerminalPaneAccount(result.id)
      const match = matchTerminalPaneAccount(saved, {
        provider: 'antigravity',
        paneKey,
        incarnationId: result.incarnationId,
        launchTokenHash: launchTokenHash(launchToken)
      })
      if (match.matched && match.accountId) {
        state.deps.runtime?.noteAntigravityTerminalLaunched?.(
          result.id,
          match.accountId,
          saved?.sessionId ?? null
        )
      }
    }
    return
  }
  const provider =
    isolatedAgy && (state.routedAgy || antigravityLaunchAccountId !== undefined)
      ? 'antigravity'
      : resolveLaunchedAgent(state.launchCommand, args.launchAgent)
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
    (isolatedAgy
      ? antigravityLaunchAccountId !== undefined
      : Boolean(antigravityLaunchAccountId) &&
        AGY_HOST_SELECTION.selectionRevision() === state.antigravityLaunchSelectionRevision)
  ) {
    accountId = antigravityLaunchAccountId || null
    state.deps.runtime?.noteAntigravityTerminalLaunched?.(
      result.id,
      antigravityLaunchAccountId!,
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
