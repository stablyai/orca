import { namedPaneStart } from '../../../runtime/terminal/launch/claude-kept-pane'
import { needsResumeCommand } from '#shared/terminal/pty/lifecycle/pane-attach-only-view'
import type { PtySpawnOperationState } from './spawn-operation-state'
import { terminalStart } from '../../../telemetry/existing-session-start'
import { basename, dirname } from 'node:path'
import {
  isAutomaticSwitchingOn,
  type AutomaticSwitchPreferences
} from '#shared/settings/automatic-account-switching'
import { isPerAccountManagedCodexHome } from '#shared/ai-vault/resume/ai-vault-resume-preparation'
import { codexRolloutLocation } from '../../../codex/history/resume/codex-rollout-path-in-home'
import { launchTokenHash } from '#shared/agent-hook-listener/transport/agent-hook-spool'
import { normalizeAgentProviderSession } from '#shared/agent-session/lifecycle/agent-session-resume'
import { AGY_HOST_SELECTION } from '../../../antigravity/accounts/agy-account-selection'
import type { CodexPaneAccountRecord } from '../../../codex/configuration/homes/codex-pane-account-registry-types'
import { recordTerminalPaneAccount } from '../../../pty/pane/terminal-pane-account-registry'
import { resolveLaunchedAgent } from '../../../runtime/terminal/launch/runtime-agent-launch-resolution'
import type { PtySpawnCommitState } from './spawn-commit-assembly'

export function savedCodexRestoreAccount(id?: string, path?: string): string | undefined {
  if (id || !path) {
    return id
  }
  const home = codexRolloutLocation(path)?.home
  return home && isPerAccountManagedCodexHome(home) ? basename(dirname(home)) : undefined
}

export function publishSpawnAccount(
  state: Pick<
    PtySpawnCommitState,
    | 'stablePaneOwner'
    | 'args'
    | 'result'
    | 'launchCommand'
    | 'codexResumeLaunch'
    | 'antigravityLaunchAccountId'
    | 'antigravityLaunchSelectionRevision'
    | 'deps'
  >,
  paneKey: string | null,
  resumeArgvDropped: boolean,
  codexRoute: CodexPaneAccountRecord | null,
  launchToken?: string,
  settings?: AutomaticSwitchPreferences
): 'same' | 'automatic' | 'changed' | undefined {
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
  if (resume && !args.connectionId) {
    // Continued on the selected account by a person: the old account is no longer the one it wants.
    const path = namedPaneStart(paneKey)?.selected ? undefined : resume.transcriptPath
    terminalStart(provider, path, launchToken, undefined, resume.id)
  }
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
    const before = state.codexResumeLaunch?.restoredFromAccountId
    if (
      before &&
      sessionId &&
      provider === 'codex' &&
      !args.connectionId &&
      accountId !== undefined
    ) {
      return accountId === before
        ? 'same'
        : isAutomaticSwitchingOn(settings, provider)
          ? 'automatic'
          : 'changed'
    }
  }
  return undefined
}

export function terminalRefused(args: PtySpawnOperationState['args'], error: unknown) {
  if (error instanceof Error && needsResumeCommand(error.message)) {
    return
  }
  if (args.resumeProviderSession && !args.connectionId) {
    terminalStart(args.launchAgent, args.resumeProviderSession.transcriptPath, undefined, error)
  }
}
