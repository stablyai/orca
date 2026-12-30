import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  claudeConfigFolderKey,
  claudeTranscriptConfigDir
} from '#shared/agent-accounts/claude/claude-pane-account-folder'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { sameFile } from '../../../codex/history/bridges/codex-legacy-session-copy-name-ops'
import { ptyIncarnationById } from '../../../providers/pty/ownership-state'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import {
  isResumableTuiAgent,
  normalizeAgentProviderSession
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'

const CLAUDE_FOLDER_WORD = /CLAUDE_(CONFIG_DIR|PROFILE_POINTER)=/
// One file read at a time: an unreachable drive holds one filesystem thread, and no start waits.
let transcriptChecks = Promise.resolve()

/** Both spawn entry points seed resume identity before the first hook so phone/chat/process readers can address its transcript. */
export function seedResumeLaunchIdentityFromSpawn(args: {
  paneKey: string | null | undefined
  launchAgent: unknown
  resumeProviderSession: unknown
  connectionId: string | null | undefined
  worktreeId: unknown
  launchedAt: Date | undefined
  /** The Codex resume fell back to a fresh session, so the pane does not hold this one. */
  resumeArgvDropped: boolean
  result: PtySpawnResult
  claudeAuth?: { configDir: string; runtime?: 'host' | 'wsl' } | null
  launchCommand?: string
}): void {
  // Reattach already owns identity; SSH status rows belong to the relay.
  if (
    !args.paneKey ||
    args.resumeArgvDropped ||
    args.result.isReattach === true ||
    args.connectionId ||
    !args.launchedAt
  ) {
    return
  }
  const launch = { ...args, paneKey: args.paneKey, launchedAt: args.launchedAt.getTime() }
  seedResumeLaunchIdentity(launch)
  const { claudeAuth, launchCommand = '', result } = args
  const router = getClaudeProfileRouter()
  if (!router || claudeAuth?.runtime !== 'host' || CLAUDE_FOLDER_WORD.test(launchCommand)) {
    return
  }
  const row = agentHookServer.getStatusSnapshotForPane(launch.paneKey)[0]
  const from = row?.providerSession?.transcriptPath
  const folder = claudeTranscriptConfigDir(from)
  const resumed = normalizeAgentProviderSession(args.resumeProviderSession)
  // Another path in a row newer than the launch is the new Claude's own word.
  const reported = from !== resumed?.transcriptPath && row?.receivedAt >= launch.launchedAt
  if (!from || !folder || reported || row.providerSession?.id !== resumed?.id) {
    return
  }
  const isFolder = (dir: string) => claudeConfigFolderKey(dir) === claudeConfigFolderKey(folder)
  if (isFolder(claudeAuth.configDir)) {
    return
  }
  const to = join(claudeAuth.configDir, from.slice(folder.length))
  const isLive = () => ptyIncarnationById.get(result.id) === (result.incarnationId ?? null)
  const read = (path: string) => stat(path, { bigint: true })
  transcriptChecks = transcriptChecks
    .then(async () => {
      const accounts = router.savedAccounts().map((account) => router.accountHome(account.id))
      if (!isLive() || ![router.systemDefaultHome(), ...accounts].some(isFolder)) {
        return
      }
      if (sameFile(await read(from), await read(to)) && isLive()) {
        const resumeProviderSession = { ...row.providerSession, transcriptPath: to }
        seedResumeLaunchIdentity({ ...launch, resumeProviderSession, movedFrom: from })
      }
    })
    .catch(() => {})
}

/** Seed resumes typed into existing shell panes, including phone Session History; callers exclude SSH. */
export function seedResumeLaunchIdentity(args: {
  paneKey: string
  launchAgent: unknown
  resumeProviderSession: unknown
  worktreeId: unknown
  launchedAt: number
  movedFrom?: string
}): void {
  const agent = args.launchAgent
  const providerSession = normalizeAgentProviderSession(args.resumeProviderSession)
  if (!providerSession || !isResumableTuiAgent(agent)) {
    return
  }
  // Pi-family resumes require transcript paths, not session IDs alone.
  if ((agent === 'pi' || agent === 'prime-agent') && !providerSession.transcriptPath) {
    return
  }
  agentHookServer.recordLaunchResumeIdentity({
    paneKey: args.paneKey,
    ...(typeof args.worktreeId === 'string' ? { worktreeId: args.worktreeId } : {}),
    agentType: agent,
    providerSession,
    movedFrom: args.movedFrom,
    launchedAt: args.launchedAt
  })
}
