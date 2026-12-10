import type { Bot } from '../../shared/bot-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'

export function botHomeMoveQuiescence(deps: {
  acquire: (key: string) => Promise<() => void>
  ensureHost: () => Promise<void>
  ptys: () => ReadonlyMap<string, { worktreeId: string }>
  store: () => RuntimeStore
}) {
  return async (bot: Bot) => {
    if (bot.shares?.some((share) => share.kind === 'account')) {
      throw new Error('Moving a shared bot home needs teammate chat migration first.')
    }
    const key = folderWorkspaceKey(bot.folderWorkspaceId)
    const release = await deps.acquire(key)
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
      if (records.some((row) => row.launchDirectory !== undefined)) {
        throw new Error(
          'An adopted chat pins its launch folder. Moving this home needs a chat migration first.'
        )
      }
      if ([...deps.ptys().values()].some((pty) => pty.worktreeId === key)) {
        throw new Error('Close this bot home’s terminals before moving it.')
      }
      const store = deps.store()
      if (
        (store.getWorkspaceSessionHostIds?.() ?? []).some(
          (id) => (store.getWorkspaceSession?.(id)?.openFilesByWorktree?.[key]?.length ?? 0) > 0
        )
      ) {
        throw new Error(
          'Close this bot home’s editor files before moving it; save any unsaved edits first.'
        )
      }
      return release
    } catch (error) {
      release()
      throw error
    }
  }
}
