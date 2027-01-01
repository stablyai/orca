import { lstat, readdir, realpath, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { claudeTranscriptConfigDir } from '#shared/agent-accounts/claude/claude-pane-account-folder'
import { isClaudeSessionId, readJobState } from '#shared/agent-hook-listener/claude-job-state'
import { findClaudeExecutableIndex } from '#shared/agent-launch/startup/agent-resume-launch-command'
import { dropAgentResumeArgvFromCommand } from '#shared/agent-launch/startup/agent-resume-argv-drop'
import {
  tokenizeStartupCommand,
  type AgentStartupShell
} from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { normalizeAgentProviderSession } from '#shared/agent-session/lifecycle/agent-session-resume'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { claudeProjectsHostDirs } from '../../../ai-vault/discovery/session-scanner-roots'
import { readUserClaudeConfigDir } from '../../../claude-accounts/profiles/claude-profile-paths'
import {
  getClaudeObservedConfigDirs,
  getClaudeProfileRouter
} from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { resolveLoginShellEnvironment } from '../../../shell-environment/login-shell-environment'
import type { PtySpawnLaunchOptionsInput } from './spawn-options-assembly'

type NeverPromptedResumeInput = Pick<
  PtySpawnLaunchOptionsInput,
  'codexRuntime' | 'expectedWslDistro'
> & {
  claudeAuth?: Pick<NonNullable<PtySpawnLaunchOptionsInput['claudeAuth']>, 'validateResume'> | null
  args: Pick<
    PtySpawnLaunchOptionsInput['args'],
    'connectionId' | 'launchConfig' | 'resumeOrigin' | 'resumeProviderSession'
  >
}

type ClaudeNeverPromptedResume = {
  command: string | undefined
  /** The launch starts a fresh session, so the pane no longer holds the saved one. */
  resumeArgvDropped: boolean
}

/**
 * Claude writes a transcript only on the first prompt, so restoring a pane nothing was sent in runs
 * `--resume` of an id it never saved and fails with "No conversation found" (#81800). Start fresh
 * with the same flags only when the recorded transcript and every projects folder prove it absent;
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
    input.claudeAuth?.validateResume ||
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
  if (dropped.status !== 'dropped' || !(await transcriptProvenAbsent(session.id, transcriptPath))) {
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

async function transcriptProvenAbsent(sessionId: string, transcriptPath: string): Promise<boolean> {
  const configDir = claudeTranscriptConfigDir(transcriptPath)
  if (!configDir) {
    return false
  }
  try {
    const recordedDir = join(configDir, 'projects')
    // A missing or empty folder can be a disk that is not mounted or synced yet.
    if ((await readdir(recordedDir)).length === 0 || !(await isMissing(transcriptPath))) {
      return false
    }
    // A background job's conversation can go on under another id (claude-saved-resume follows it).
    if (await readJobState(transcriptPath, sessionId)) {
      return false
    }
    const scanned = new Set<string>()
    for (const projectsDir of new Set([recordedDir, ...(await knownProjectsDirs())])) {
      if (!(await holdsNoTranscript(projectsDir, `${sessionId}.jsonl`, scanned))) {
        return false
      }
    }
    return true
  } catch {
    return false
  }
}

/** Unlike claudeProfileHistoryDirs, keeps the homes it would drop as linked or offline. */
async function knownProjectsDirs(): Promise<string[]> {
  const homes = [
    readUserClaudeConfigDir(await resolveLoginShellEnvironment()),
    ...(getClaudeObservedConfigDirs()?.list() ?? []),
    ...((await getClaudeProfileRouter()?.accountHomesAsync({ strictErrors: true })) ?? [])
  ]
  return [
    ...claudeProjectsHostDirs(),
    ...homes.flatMap((home) => (home ? [join(home, 'projects')] : []))
  ]
}

/** Unlike the id lookup, follows links and throws for any folder it cannot read. */
async function holdsNoTranscript(
  projectsDir: string,
  fileName: string,
  scanned: Set<string>
): Promise<boolean> {
  if (isWslUncPath(projectsDir)) {
    return false
  }
  if (await isMissing(projectsDir)) {
    const home = dirname(projectsDir)
    // A deleted home holds nothing; one whose parent is gone too can be an unmounted disk.
    return (await stat((await isMissing(home)) ? dirname(home) : home)).isDirectory()
  }
  // Accounts can link one shared projects folder.
  const target = await realpath(projectsDir)
  if (scanned.has(target)) {
    return true
  }
  scanned.add(target)
  for (const entry of await readdir(projectsDir, { withFileTypes: true })) {
    if (entry.isFile()) {
      continue
    }
    const bucket = join(projectsDir, entry.name)
    if (entry.isSymbolicLink()) {
      // Throws for a dangling link, whose files would otherwise read as missing.
      await stat(bucket)
    }
    if (!(await isMissing(join(bucket, fileName)))) {
      return false
    }
  }
  return true
}

/** Throws when the path cannot be checked; a dangling link counts as present. */
async function isMissing(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return false
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return true
    }
    throw error
  }
}
