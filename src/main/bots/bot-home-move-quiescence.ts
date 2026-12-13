import {
  acquireBotHomeEditorMoveHold,
  botHomeContainsEditorPath,
  retireBotHomeEditorPaths
} from './bot-home-move-editor-guard'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { PtyLivenessVerdict } from '../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import type { Bot } from '../../shared/bot-types'
import { physicalWorkspaceOf } from '../../shared/workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'

export type BotHomeMoveRelease = {
  release: () => void
  rebaseLaunchDirectories: (to: string) => Promise<void>
}

export function botHomeMoveQuiescence(deps: {
  acquire: (key: string) => Promise<() => void>
  ensureHost: () => Promise<void>
  ptys: () => ReadonlyMap<string, { worktreeId: string; incarnationId?: string | null }>
  getPtyLivenessVerdict: (ptyId: string) => PtyLivenessVerdict | null
  store: () => RuntimeStore
}) {
  return async (
    bot: Bot,
    homes: readonly string[] = [],
    recovery = false
  ): Promise<BotHomeMoveRelease> => {
    if (bot.shares?.some((share) => share.kind === 'account')) {
      throw new Error('Moving a shared bot home needs teammate chat migration first.')
    }
    const key = folderWorkspaceKey(bot.folderWorkspaceId)
    const releaseWorkspace = await deps.acquire(key)
    const releaseEditors = acquireBotHomeEditorMoveHold(key, homes)
    const release = () => {
      releaseEditors()
      releaseWorkspace()
    }
    try {
      await deps.ensureHost()
      const host = getStructuredAgentSessionHost()
      if (!host) {
        throw new Error('Chat ownership is unavailable; the home was not moved.')
      }
      const sessions = host.deps.store
      await sessions.waitForPendingMutations()
      if (sessions.listHeldSessionIds().some(sessions.isSessionUnreadable)) {
        throw new Error('Unreadable chat ownership prevents a safe home move.')
      }
      const records = sessions.listRecords().filter((row) => row.location.workspaceId === key)
      const blocking = records.filter(
        (row) =>
          row.lease.claimStatus !== 'released' || row.lease.ownerProcess || row.lease.unreconciled
      )
      if (blocking.length > 0) {
        const chats = blocking
          .map((row) =>
            row.conversationName ? `${row.conversationName} (${row.sessionId})` : row.sessionId
          )
          .join(', ')
        throw new Error(
          `Chats still blocking this move: ${chats}. Sleep this bot’s chats and wait for them to stop before moving its home.`
        )
      }
      if (
        records.some(
          (row) =>
            (row.launchDirectory !== undefined &&
              !(recovery ? homes : homes.slice(0, 1)).includes(row.launchDirectory)) ||
            row.location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
            row.location.workspaceKind !== 'folder' ||
            row.location.wslDistro !== null ||
            row.providerHandleChain.some((link) => link.origin === 'adopted')
        )
      ) {
        throw new Error(
          'An adopted chat pins its launch folder. Moving this home needs a chat migration first.'
        )
      }
      if (
        [...deps.ptys()].some(([ptyId, pty]) => {
          if (physicalWorkspaceOf(pty.worktreeId) !== key) {
            return false
          }
          const verdict = deps.getPtyLivenessVerdict(ptyId)
          // CLI close retains runtime rows. Only owning-host exit proof for this exact
          // incarnation clears the gate; disconnection and old receipts cannot do so.
          return !(
            verdict?.status === 'exited' &&
            pty.incarnationId &&
            verdict.incarnationId === pty.incarnationId
          )
        })
      ) {
        throw new Error('Close this bot home’s terminals before moving it.')
      }
      const store = deps.store()
      if (
        (store.getWorkspaceSessionHostIds?.() ?? []).some((id) =>
          Object.entries(store.getWorkspaceSession?.(id)?.openFilesByWorktree ?? {}).some(
            ([workspace, files]) =>
              (files ?? []).some(
                (file) =>
                  physicalWorkspaceOf(workspace) === key ||
                  homes.some((home) => botHomeContainsEditorPath(home, file.filePath))
              )
          )
        )
      ) {
        throw new Error(
          'Close this bot home’s editor files before moving it; save any unsaved edits first.'
        )
      }
      return {
        release,
        rebaseLaunchDirectories: async (to: string) => {
          if (!homes.includes(to)) {
            throw new Error('Invalid bot home move target.')
          }
          for (const row of records) {
            await sessions.updateRecord(row.sessionId, {
              kind: 'bot-home-directory',
              workspaceId: key,
              from: homes,
              to,
              now: Date.now()
            })
          }
          retireBotHomeEditorPaths(key, homes, to)
        }
      }
    } catch (error) {
      release()
      throw error
    }
  }
}
