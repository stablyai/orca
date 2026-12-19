import { copyFile, lstat, mkdir, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { copyPath } from '../../../../../shared/copy-path'
import { encodeClaudeProjectPath } from '../../../../ai-vault/scanners/claude/claude-project-dir-encoding'
import {
  SESSION_ARCHIVE_TRANSCRIPT_DIR,
  type ConversationArchiveManifest,
  type SessionArchiveTranscriptFile
} from './session-archive-manifest'
import { sha256File } from './session-archive-store'
import { copyCodexRolloutForThisHost } from './codex-rollout-host-provider'

export type TranscriptRoot = ConversationArchiveManifest['transcript']['root']

/** Where this host's agents keep history: the shared stores every account home links into. */
export type AgentHistoryRoots = { claudeProjects: string; codexSessions: string }

const SAFE_SESSION_ID = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,199}$/
const CODEX_SESSIONS_DIR = 'sessions'

export function transcriptRootForAgent(agent: string): TranscriptRoot | null {
  return agent === 'claude' ? 'claude-projects' : agent === 'codex' ? 'codex-sessions' : null
}

/**
 * Copies one session's transcript into `<staging>/transcript`, from the path the agent's own hook
 * reported (so whichever account home ran it). Allow-list: Claude's `<id>.jsonl` and its `<id>/`
 * sibling folder (subagents, tool results); Codex's one rollout file. Nothing else from an account
 * home (credentials, settings) is ever read, and links are never followed or copied.
 */
export async function packTranscript(args: {
  staging: string
  root: TranscriptRoot
  sessionId: string
  transcriptPath: string
  roots: AgentHistoryRoots
}): Promise<{ files: SessionArchiveTranscriptFile[]; digest: string }> {
  if (!SAFE_SESSION_ID.test(args.sessionId)) {
    throw new Error('The agent session id cannot name a transcript.')
  }
  const transcriptPath = await realpath(args.transcriptPath)
  // Account homes link their history into the shared store, so the real path is inside it.
  const store = await realpath(
    args.root === 'claude-projects' ? args.roots.claudeProjects : args.roots.codexSessions
  )
  if (
    !isContained(store, transcriptPath) ||
    !transcriptPath.endsWith('.jsonl') ||
    !(await isRegularFile(transcriptPath))
  ) {
    throw new Error('The agent transcript is not a session file in its history store.')
  }
  const out = join(args.staging, SESSION_ARCHIVE_TRANSCRIPT_DIR)
  await mkdir(out, { recursive: true, mode: 0o700 })
  const fileName = basename(transcriptPath)
  await copyFile(transcriptPath, join(out, fileName))
  const files: SessionArchiveTranscriptFile[] = [
    { archived: fileName, relative: transcriptRelative(args.root, transcriptPath) }
  ]
  if (args.root === 'claude-projects') {
    const siblings = join(dirname(transcriptPath), args.sessionId)
    if (await isDirectory(siblings)) {
      await copyPath(siblings, join(out, args.sessionId), {
        recursive: true,
        filter: isNotSymlink
      })
      files.push({ archived: args.sessionId, relative: args.sessionId })
    }
  }
  return { files, digest: await sha256File(join(out, fileName)) }
}

/** Claude keys a session by its cwd bucket, re-keyed on restore; Codex by date under `sessions`. */
function transcriptRelative(root: TranscriptRoot, transcriptPath: string): string {
  if (root === 'claude-projects') {
    return basename(transcriptPath)
  }
  const segments = transcriptPath.split(sep)
  const at = segments.lastIndexOf(CODEX_SESSIONS_DIR)
  if (at === -1 || at === segments.length - 1) {
    throw new Error('The Codex rollout is not under a sessions folder.')
  }
  return segments.slice(at + 1).join('/')
}

/**
 * Puts the transcript where this host's agent resumes it: Claude under the bucket of the target
 * cwd, Codex at the same date path. Every source must be a file or folder the manifest listed.
 */
export async function restoreTranscript(args: {
  turnDir: string
  roots: AgentHistoryRoots
  manifest: ConversationArchiveManifest
  targetCwd: string
}): Promise<string> {
  const { transcript, files } = args.manifest
  const destination =
    transcript.root === 'claude-projects'
      ? join(args.roots.claudeProjects, encodeClaudeProjectPath(args.targetCwd))
      : args.roots.codexSessions
  const archivedDir = join(args.turnDir, SESSION_ARCHIVE_TRANSCRIPT_DIR)
  const listed = files.map((file) => file.path)
  let restored: string | null = null
  for (const file of transcript.files) {
    const source = join(archivedDir, file.archived)
    const target = join(destination, ...file.relative.split('/'))
    const archivedPath = `${SESSION_ARCHIVE_TRANSCRIPT_DIR}/${file.archived}`
    const info = await lstat(source)
    const covered = info.isFile()
      ? listed.includes(archivedPath)
      : info.isDirectory() && listed.some((path) => path.startsWith(`${archivedPath}/`))
    if (!covered || !isContained(archivedDir, source) || !isContained(destination, target)) {
      throw new Error('The archived transcript names a path the archive does not hold.')
    }
    await mkdir(dirname(target), { recursive: true, mode: 0o700 })
    if (info.isDirectory()) {
      await copyPath(source, target, { recursive: true, force: true, filter: isNotSymlink })
    } else {
      await (transcript.root === 'codex-sessions'
        ? copyCodexRolloutForThisHost(source, target)
        : copyFile(source, target))
      restored ??= target
    }
  }
  if (!restored) {
    throw new Error('The session archive holds no transcript file.')
  }
  return restored
}

function isContained(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

async function isNotSymlink(source: string): Promise<boolean> {
  return lstat(source).then(
    (info) => !info.isSymbolicLink(),
    () => false
  )
}

async function isRegularFile(path: string): Promise<boolean> {
  return lstat(path).then(
    (info) => info.isFile(),
    () => false
  )
}

async function isDirectory(path: string): Promise<boolean> {
  return lstat(path).then(
    (info) => info.isDirectory(),
    () => false
  )
}
