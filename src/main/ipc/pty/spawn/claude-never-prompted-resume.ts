import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { claudeTranscriptConfigDir } from '#shared/agent-accounts/claude/claude-pane-account-folder'
import { isClaudeSessionId } from '#shared/agent-hook-listener/claude-job-state'
import { findClaudeExecutableIndex } from '#shared/agent-launch/startup/agent-resume-launch-command'
import { dropAgentResumeArgvFromCommand } from '#shared/agent-launch/startup/agent-resume-argv-drop'
import {
  tokenizeStartupCommand,
  type AgentStartupShell
} from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { normalizeAgentProviderSession } from '#shared/agent-session/lifecycle/agent-session-resume'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import type { PtySpawnLaunchOptionsInput } from './spawn-options-assembly'

type NeverPromptedResumeInput = Pick<
  PtySpawnLaunchOptionsInput,
  'codexRuntime' | 'expectedWslDistro' | 'cwd'
> & {
  args: Pick<
    PtySpawnLaunchOptionsInput['args'],
    'connectionId' | 'launchConfig' | 'resumeOrigin' | 'resumeProviderSession'
  >
}

export type ClaudeNeverPromptedResume = {
  command: string | undefined
  /** The launch starts a fresh session, so the pane no longer holds the saved one. */
  resumeArgvDropped: boolean
}

/**
 * Claude writes a transcript only on the first prompt, so restoring a pane nothing was sent in runs
 * `--resume` of an id it never saved and fails with "No conversation found" (#81800). Start fresh
 * with the same flags only when the recorded transcript and every lookup by id prove it absent;
 * anything unreadable, remote, WSL or user-requested keeps the resume as built.
 */
export async function withClaudeNeverPromptedFreshStart(
  input: NeverPromptedResumeInput,
  command: string | undefined,
  agent: string | undefined,
  shell: AgentStartupShell
): Promise<ClaudeNeverPromptedResume> {
  const kept = { command, resumeArgvDropped: false }
  const { args } = input
  const session = normalizeAgentProviderSession(args.resumeProviderSession)
  const transcriptPath = session?.transcriptPath?.trim()
  if (
    !command ||
    agent !== 'claude' ||
    // A restart the user asked for must resume exactly or refuse; only saved restores fall back.
    args.resumeOrigin !== 'saved' ||
    // A transcript-less fork reopens its parent instead (claude-fork-resume-fallback).
    args.launchConfig?.forkParentSessionId ||
    session?.key !== 'session_id' ||
    !isClaudeSessionId(session.id) ||
    // SSH transcripts live on their host; a WSL guest's are not searched by id.
    args.connectionId ||
    input.codexRuntime === 'wsl' ||
    input.expectedWslDistro ||
    !transcriptPath ||
    !isLocalTranscriptPath(transcriptPath)
  ) {
    return kept
  }
  const tokenized = tokenizeStartupCommand(command, shell)
  if (!tokenized.ok || findClaudeExecutableIndex(tokenized.tokens, shell) === -1) {
    return kept
  }
  // Only the trailing `--resume <id>`; a recorded `--effort` stays, as the pane first launched.
  const dropped = dropAgentResumeArgvFromCommand({
    command,
    agent: 'claude',
    providerSession: { key: 'session_id', id: session.id }
  })
  if (
    dropped.status !== 'dropped' ||
    !(await transcriptProvenAbsent(input, session.id, transcriptPath))
  ) {
    return kept
  }
  return { command: dropped.command, resumeArgvDropped: true }
}

/** A plain absolute path on this machine; SSH and WSL guest spellings are never local. */
function isLocalTranscriptPath(path: string): boolean {
  if (!path.toLowerCase().endsWith('.jsonl') || isWslUncPath(path)) {
    return false
  }
  return process.platform === 'win32' ? /^[a-z]:[\\/]/i.test(path) : path.startsWith('/')
}

async function transcriptProvenAbsent(
  input: NeverPromptedResumeInput,
  sessionId: string,
  transcriptPath: string
): Promise<boolean> {
  const configDir = claudeTranscriptConfigDir(transcriptPath)
  if (!configDir) {
    return false
  }
  try {
    await stat(transcriptPath)
    return false
  } catch (error) {
    // EACCES, EPERM, EIO and the like say nothing about whether the conversation exists.
    if (!isDefinitiveAbsence(error)) {
      return false
    }
  }
  try {
    const { resolveSessionFilePath } = await import('../../../native-chat/session-file-resolver')
    // Strict: a failed read throws instead of reading as a miss.
    const lookup = { cwd: input.cwd, hostOnly: true, strictErrors: true }
    // Orca's own roots, then the recorded folder, which a launch-time CLAUDE_CONFIG_DIR can name.
    return (
      (await resolveSessionFilePath('claude', sessionId, lookup)) === null &&
      (await resolveSessionFilePath('claude', sessionId, {
        ...lookup,
        claudeProjectsDir: join(configDir, 'projects')
      })) === null
    )
  } catch {
    return false
  }
}
