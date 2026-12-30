import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type {
  AiVaultPrepareSessionResumeArgs,
  AiVaultPrepareSessionResumeResult
} from '#shared/ai-vault/resume/ai-vault-resume-preparation'
import { claudeDestinationBucket } from '../claude/transcripts/claude-conversation-copy'
import { materializeClaudeConversationTranscript } from '../claude/transcripts/claude-rewind-transcript'
import { getClaudeProfileRouter } from '../claude-accounts/profiles/routing/claude-profile-installed-router'
import { resolveSessionFilePath } from '../native-chat/session-file-resolver'
import {
  parseWslUncPath,
  windowsDrivePathToLinux,
  wslUncPathToLinux
} from '#shared/file-access/wsl-paths'
import { wslAutomountRootFor } from '../wsl/filesystem/wsl-automount-roots'

/** A chat saved inside WSL resumes under its distro's Linux path, so its bucket is named from that path. */
async function claudeCwdForSource(
  filePath: string,
  cwd: string | undefined
): Promise<string | undefined> {
  const distro = parseWslUncPath(filePath)?.distro
  if (!distro || cwd === undefined) {
    return cwd
  }
  const inDistro = wslUncPathToLinux(cwd, distro)
  if (inDistro) {
    return inDistro
  }
  if (process.platform === 'win32' && /^[a-z]:[/\\]/i.test(cwd)) {
    // The terminal's cd uses the distro's own drive root, which may not have been read yet.
    const { settleWslAutomountRoot } = await import('../wsl/filesystem/wsl-automount-root')
    await settleWslAutomountRoot(distro)?.catch((error: unknown) => {
      console.warn(`[ai-vault] ${String(error)}; the fork copy uses ${wslAutomountRootFor(distro)}`)
    })
  }
  return windowsDrivePathToLinux(cwd, wslAutomountRootFor(distro)) ?? cwd
}

/** A terminal Claude chat's fork: a new conversation ending at one transcript entry, placed in the
 *  project folder Claude resumes from (the destination worktree's, or the source's). Null when the
 *  request asks for no cut, so the ordinary fork path handles it. */
export async function copyTerminalChatForkCut(
  args: AiVaultPrepareSessionResumeArgs
): Promise<AiVaultPrepareSessionResumeResult | null> {
  if (!args.fork || args.agent !== 'claude' || !args.forkThroughEntryId || !args.sessionId) {
    return null
  }
  const bucket = claudeDestinationBucket(
    await claudeCwdForSource(args.filePath, args.destinationCwd)
  )
  // Sessions sit in <home>/projects/<bucket>/<id>.jsonl, so the destination is a sibling bucket.
  const destinationDirectory = bucket ? join(dirname(dirname(args.filePath)), bucket) : undefined
  if (destinationDirectory) {
    await mkdir(destinationDirectory, { recursive: true })
  }
  const copy = await materializeClaudeConversationTranscript({
    sourcePath: args.filePath,
    sourceSessionId: args.sessionId,
    throughEntryId: args.forkThroughEntryId,
    ...(destinationDirectory ? { destinationDirectory } : {})
  })
  if (!copy) {
    throw new Error(
      'Claude could not find this message in the saved chat. Open the chat again and try again.'
    )
  }
  return {
    useRealCodexHome: false,
    forkedSession: { agent: 'claude', sessionId: copy.sessionId, filePath: copy.filePath }
  }
}

/** The phone's fork of a terminal Claude chat it names only by session id: find the transcript among
 *  this host's Claude homes, cut it, and describe the copy as a CLI fork source for this workspace. */
export async function prepareTerminalChatForkForWorkspace(
  sessionId: string,
  throughEntryId: string,
  workspacePath: string
): Promise<AiVaultPrepareSessionResumeResult> {
  const router = getClaudeProfileRouter()
  // The roots desktop lookup reads (custom, observed and account CLAUDE_CONFIG_DIRs), then the system home.
  const filePath =
    (await resolveSessionFilePath('claude', sessionId, { hostOnly: true })) ??
    (router
      ? await resolveSessionFilePath('claude', sessionId, {
          claudeProjectsDir: join(router.systemDefaultHome(), 'projects')
        })
      : null)
  const cut = filePath
    ? await copyTerminalChatForkCut({
        agent: 'claude',
        sessionId,
        filePath,
        codexHome: null,
        executionHostId: 'local',
        fork: true,
        forkThroughEntryId: throughEntryId,
        destinationCwd: workspacePath
      })
    : null
  const forked = cut?.forkedSession
  if (cut && forked) {
    return {
      ...cut,
      cliForkSource: {
        agent: 'claude',
        sessionId: forked.sessionId,
        filePath: forked.filePath ?? '',
        cwd: workspacePath,
        codexHome: null,
        executionHostPlatform: process.platform,
        sourceAgent: 'claude'
      }
    }
  }
  throw new Error('chat_fork_source_unavailable')
}
