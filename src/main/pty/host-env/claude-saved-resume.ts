import { ClaudeSessionContinuationTracker } from '#shared/agent-hook-listener/providers/claude/session-continuation/claude-session-continuation'
import { isClaudeSessionId } from '#shared/agent-hook-listener/providers/claude/session-continuation/claude-job-state'
import { normalizeAgentProviderSession } from '#shared/agent-session/lifecycle/agent-session-resume'
import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV } from '#shared/agent-launch/startup/setup-agent-sequencing'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { isEquivalentPaneKey } from '#shared/workspace-layout/stable-pane-id'
import {
  claudeResumesBackgroundSession,
  probeRecentClaudeCliVersion
} from '../../claude/cli-capabilities/claude-hook-event-versions'
import { CLAUDE_CLI_FLAG_PROBE_BUDGET_MS } from '../../claude/cli-capabilities/claude-cli-flag-support'
import { resolveClaudeCommandAsync } from '../../codex-cli/command'
import type { PaneAgentsPart } from '../../runtime/agent-session/status/pane-agents-part'
import type {
  AgentSessionResumeClaim,
  AgentSessionResumeClaims
} from '../../runtime/session-lifecycle/projection/agent-session-resume-claims'
import {
  admitResumeSpawn,
  type ResumeSpawnAdmission,
  type ResumeSpawnArgs
} from './saved-resume-admission'

/**
 * Claude Code records a conversation's move to a new session only in the old transcript, so the
 * saved id reopens a frozen copy. Points the launch at the moved session, holding it until the
 * caller settles the claim; null leaves the saved resume as built.
 */
export async function followMovedClaudeResume(
  runtime:
    | (NonNullable<Parameters<typeof admitResumeSpawn>[0]> & {
        parts: { agents: Pick<PaneAgentsPart, 'getAgentRowsForProviderSession'> }
      })
    | undefined,
  claims: AgentSessionResumeClaims | undefined,
  args: ResumeSpawnArgs,
  wslDistro: string | null,
  options: Pick<ResumeSpawnArgs, 'command' | 'env'>,
  paneKey: string | null
): Promise<{ admission: ResumeSpawnAdmission; claim: AgentSessionResumeClaim } | null> {
  const saved = normalizeAgentProviderSession(args.resumeProviderSession)
  if (
    !runtime ||
    !claims ||
    !paneKey ||
    args.launchAgent !== 'claude' ||
    args.resumeOrigin !== 'saved' ||
    args.connectionId ||
    wslDistro !== null ||
    !isClaudeSessionId(saved?.id) ||
    ![options.command, options.env?.[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]].some((command) =>
      command?.includes(saved.id)
    )
  ) {
    return null
  }
  const moved = await new ClaudeSessionContinuationTracker().resolve(saved)
  if (!moved || !(await launchedClaudeResumesBackgroundSession())) {
    return null
  }
  // Another pane or a chat holding the moved session owns it; this pane keeps its saved one.
  const heldElsewhere = runtime.parts.agents
    .getAgentRowsForProviderSession('claude', moved)
    .some((row) => !isEquivalentPaneKey(row.paneKey, paneKey))
  // A restore still starting has no row yet, so claim before the next await.
  const claim = heldElsewhere
    ? null
    : claims.claim({ agent: 'claude', providerSession: moved }, paneKey)
  if (!claim) {
    return null
  }
  const admission = await admitResumeSpawn(
    runtime,
    { ...args, resumeProviderSession: moved },
    wslDistro
  )
  if (admission?.verdict !== 'admitted') {
    claim.settleFailure(false)
    return null
  }
  for (const launch of [args, options]) {
    resumeInstead(launch, saved.id, moved.id)
  }
  args.resumeProviderSession = moved
  return { admission, claim }
}

/** The moved session may still run in the background, which an older CLI refuses to resume. */
async function launchedClaudeResumesBackgroundSession(): Promise<boolean> {
  return claudeResumesBackgroundSession(
    await withTimeout(
      resolveClaudeCommandAsync().then(probeRecentClaudeCliVersion),
      CLAUDE_CLI_FLAG_PROBE_BUDGET_MS,
      null
    )
  )
}

/** Both ids are UUIDs, so swapping one for the other keeps any shell's quoting intact. */
function resumeInstead(
  launch: Pick<ResumeSpawnArgs, 'command' | 'env'>,
  savedId: string,
  movedId: string
): void {
  if (launch.command) {
    launch.command = launch.command.replaceAll(savedId, movedId)
  }
  const sequenced = launch.env?.[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]
  if (sequenced) {
    launch.env = {
      ...launch.env,
      [SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]: sequenced.replaceAll(savedId, movedId)
    }
  }
}
