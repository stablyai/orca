import { randomUUID } from 'node:crypto'
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { adoptsCliConversations } from '../../shared/agent-session/view/structured-agent-cli-conversation-adoption'
import type {
  ArchivedWorktreeChatResumePreparationArgs,
  ArchivedWorktreeChatResumePreparationResult
} from '../../shared/archived-worktree-chats/archived-worktree-chat-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import {
  encodeClaudeProjectPath,
  encodeClaudeProjectPaths
} from '../ai-vault/scanners/claude/claude-project-dir-encoding'

export type ArchivedWorktreeResumeBridgeDeps = {
  readonly homeDir?: string
  readonly claudeProjectsDir?: string
  readonly piSessionsDir?: string
  readonly generateSessionId?: () => string
}

function sameDirectory(left: string | null | undefined, right: string): boolean {
  if (!left?.trim()) {
    return false
  }
  return normalizeRuntimePathForComparison(left) === normalizeRuntimePathForComparison(right)
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

function isSafeSessionFilenameSegment(value: string): boolean {
  return value.length > 0 && !value.includes('/') && !value.includes('\\') && !value.includes('..')
}

function encodePiTargetDirName(targetPath: string): string {
  const trimmed = targetPath.length > 1 ? targetPath.replace(/[/\\]+$/, '') : targetPath
  return `--${trimmed.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`
}

async function findClaudeSourceTranscript(
  args: ArchivedWorktreeChatResumePreparationArgs,
  projectsDir: string
): Promise<string | null> {
  if (args.transcriptFilePath?.trim() && (await fileExists(args.transcriptFilePath.trim()))) {
    return args.transcriptFilePath.trim()
  }
  const sessionId = args.providerSessionId?.trim()
  if (!sessionId || !isSafeSessionFilenameSegment(sessionId) || !args.originPath?.trim()) {
    return null
  }
  for (const encoded of encodeClaudeProjectPaths(args.originPath)) {
    const candidate = join(projectsDir, encoded, `${sessionId}.jsonl`)
    if (await fileExists(candidate)) {
      return candidate
    }
  }
  return null
}

function rewriteClaudeJsonlForTarget(
  rawContent: string,
  oldSessionId: string | null,
  newSessionId: string,
  targetPath: string
): string {
  const lines = rawContent.split(/\r?\n/)
  const rewritten: string[] = []
  for (const line of lines) {
    if (!line.trim()) {
      continue
    }
    try {
      const parsed: unknown = JSON.parse(line)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>
        if (typeof record.cwd === 'string') {
          record.cwd = targetPath
        }
        if (
          typeof record.sessionId === 'string' &&
          (!oldSessionId || record.sessionId === oldSessionId)
        ) {
          record.sessionId = newSessionId
        }
        rewritten.push(JSON.stringify(record))
        continue
      }
    } catch {
      // Preserve non-JSON lines verbatim rather than discarding conversation data.
    }
    rewritten.push(line)
  }
  return rewritten.length > 0 ? `${rewritten.join('\n')}\n` : rawContent
}

function rewritePiJsonlForTarget(
  rawContent: string,
  newSessionId: string,
  targetPath: string
): string {
  const lines = rawContent.split(/\r?\n/)
  let headerRewritten = false
  const rewritten: string[] = []
  for (const line of lines) {
    if (!line.trim()) {
      continue
    }
    if (!headerRewritten) {
      try {
        const parsed: unknown = JSON.parse(line)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const record = parsed as Record<string, unknown>
          if (typeof record.cwd === 'string') {
            record.cwd = targetPath
          }
          if (typeof record.id === 'string') {
            record.id = newSessionId
          }
          headerRewritten = true
          rewritten.push(JSON.stringify(record))
          continue
        }
      } catch {
        // Keep original line if header is not JSON.
      }
    }
    rewritten.push(line)
  }
  return rewritten.length > 0 ? `${rewritten.join('\n')}\n` : rawContent
}

async function prepareClaudeCrossDirectoryCopy(
  args: ArchivedWorktreeChatResumePreparationArgs,
  deps: ArchivedWorktreeResumeBridgeDeps
): Promise<ArchivedWorktreeChatResumePreparationResult> {
  const home = deps.homeDir ?? homedir()
  const projectsDir = deps.claudeProjectsDir ?? join(home, '.claude', 'projects')
  const sourcePath = await findClaudeSourceTranscript(args, projectsDir)
  if (!sourcePath) {
    return { strategy: 'context-fallback', reason: 'source-transcript-not-found' }
  }
  const encodedTarget = encodeClaudeProjectPath(args.targetPath)
  const targetDir = join(projectsDir, encodedTarget)
  const newSessionId = (deps.generateSessionId ?? randomUUID)()
  const targetPath = join(targetDir, `${newSessionId}.jsonl`)

  const raw = await readFile(sourcePath, 'utf8')
  const rewritten = rewriteClaudeJsonlForTarget(
    raw,
    args.providerSessionId,
    newSessionId,
    args.targetPath
  )
  await mkdir(targetDir, { recursive: true })
  await writeFile(targetPath, rewritten, 'utf8')
  return {
    strategy: 'remapped',
    sessionId: newSessionId,
    filePath: targetPath
  }
}

async function preparePiCrossDirectoryCopy(
  args: ArchivedWorktreeChatResumePreparationArgs,
  deps: ArchivedWorktreeResumeBridgeDeps
): Promise<ArchivedWorktreeChatResumePreparationResult> {
  const sourcePath = args.transcriptFilePath?.trim()
  if (!sourcePath || !(await fileExists(sourcePath))) {
    return { strategy: 'context-fallback', reason: 'source-transcript-not-found' }
  }
  const home = deps.homeDir ?? homedir()
  const sessionsRoot = deps.piSessionsDir ?? join(home, '.pi', 'agent', 'sessions')
  const targetDir = join(sessionsRoot, encodePiTargetDirName(args.targetPath))
  const newSessionId = (deps.generateSessionId ?? randomUUID)()
  const fileSuffix = basename(sourcePath).endsWith('.jsonl') ? '.jsonl' : ''
  const targetPath = join(targetDir, `${newSessionId}${fileSuffix || '.jsonl'}`)

  const raw = await readFile(sourcePath, 'utf8')
  const rewritten = rewritePiJsonlForTarget(raw, newSessionId, args.targetPath)
  await mkdir(dirname(targetPath), { recursive: true })
  await writeFile(targetPath, rewritten, 'utf8')
  return {
    strategy: 'remapped',
    sessionId: newSessionId,
    filePath: targetPath
  }
}

/**
 * Prepares an archived conversation for resume in a new target directory after its original worktree was deleted.
 * Agents that key transcripts by encoded cwd (e.g. Claude Code, Pi) receive a safe, independent copy under the target bucket.
 */
export async function prepareArchivedWorktreeChatResume(
  args: ArchivedWorktreeChatResumePreparationArgs,
  deps: ArchivedWorktreeResumeBridgeDeps = {}
): Promise<ArchivedWorktreeChatResumePreparationResult> {
  if (!adoptsCliConversations(args.agent)) {
    return { strategy: 'context-fallback', reason: 'agent-not-resumable' }
  }
  if (!args.providerSessionId?.trim()) {
    return { strategy: 'context-fallback', reason: 'missing-provider-session-id' }
  }

  const parsedHost = parseExecutionHostId(args.executionHostId)
  if (parsedHost?.kind === 'ssh') {
    return { strategy: 'context-fallback', reason: 'ssh-cross-directory-unsupported' }
  }
  if (parsedHost && parsedHost.id !== LOCAL_EXECUTION_HOST_ID) {
    // Paired runtime hosts route through remote prepareAiVaultSessionForResume; if it fails, caller falls back to Tier 3.
    return {
      strategy: 'native',
      sessionId: args.providerSessionId.trim(),
      filePath: args.transcriptFilePath ?? ''
    }
  }

  const targetCwd = resolve(args.targetPath)
  if (sameDirectory(args.originPath, targetCwd)) {
    return {
      strategy: 'native',
      sessionId: args.providerSessionId.trim(),
      filePath: args.transcriptFilePath ?? ''
    }
  }

  try {
    if (args.agent === 'claude') {
      return await prepareClaudeCrossDirectoryCopy({ ...args, targetPath: targetCwd }, deps)
    }
    if (args.agent === 'pi') {
      return await preparePiCrossDirectoryCopy({ ...args, targetPath: targetCwd }, deps)
    }
  } catch (error) {
    console.warn('[archived-worktree-chats] cross-directory resume copy failed:', error)
    return {
      strategy: 'context-fallback',
      reason: error instanceof Error ? error.message : String(error)
    }
  }

  return {
    strategy: 'native',
    sessionId: args.providerSessionId.trim(),
    filePath: args.transcriptFilePath ?? ''
  }
}
