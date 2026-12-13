import { useCallback, useMemo } from 'react'
import { useAppStore } from '@/store/index'
import { useRepoById } from '@/store/repos/use-repository-catalog'
import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
import { useBots } from '@/lib/bot-catalog'
import { useBotChatTree } from '@/components/bots/use-bot-chat-tree'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { isGitRepoKind } from '../../../../../../shared/repository/repo-kind'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  HOME_BROWSE_WORKTREE_ID,
  collectExplorerBotChatBrowseChoices,
  collectExplorerBotChatCandidateRows,
  collectExplorerBrowseChoices,
  explorerBrowseWorktreePath,
  resolveExplorerBrowseWorktree,
  type ExplorerBrowseWorktreeChoice,
  type WorktreeRowLike
} from './file-explorer-browse-worktree'
import { useExplorerFinishedWorkers } from './use-explorer-finished-workers'
import {
  setBrowseFileExplorerWorktree,
  useBrowseFileExplorerWorktree
} from './use-browse-file-explorer-worktree'

/** The switcher props the toolbar's worktree picker consumes, ready to pass through. */
export type ExplorerBrowseWorktreeSwitcher = {
  choices: ExplorerBrowseWorktreeChoice[]
  value: string
  onPick: (id: string) => void
}

/**
 * The worktree the panel browses instead of the bot's own, remembered per panel. A stale pick
 * (deleted worktree, another repo) falls back to the panel's own root. Picking a sibling
 * worktree re-roots the explorer onto it; a row served by another file owner stays visible but
 * cannot be browsed from this panel.
 */
export function useFileExplorerBrowseWorktree(args: {
  activeWorktreeId: string | null
  activeWorktree: WorktreeRowLike | null
}): {
  browsedPath: string | null
  browsingOther: boolean
  browsedWorktreeId: string | null
  worktreeSwitcher: ExplorerBrowseWorktreeSwitcher | null
} {
  const { activeWorktreeId, activeWorktree } = args
  const pickedBrowseId = useBrowseFileExplorerWorktree(activeWorktreeId)
  const activeRepo = useRepoById(activeWorktree?.repoId ?? null)
  // The bot whose home this panel roots at. Only a bot home narrows the list to its chats' own
  // worktrees; every other surface (a repo checkout, a plain folder) keeps the wider list.
  const bots = useBots()
  const bot = useMemo(
    () =>
      bots.find(
        (candidate) => folderWorkspaceKey(candidate.folderWorkspaceId) === activeWorktreeId
      ) ?? null,
    [bots, activeWorktreeId]
  )
  const chatTree = useBotChatTree(bot)
  const extraFinished = useExplorerFinishedWorkers(bot, chatTree.chats)
  // Every workspace id this bot's chats created: running and finished workers, automation runs,
  // plus the finished workers the chat tree's shown page left out.
  const chatWorktreeIds = useMemo(() => {
    const ids = new Set<string>()
    for (const chat of chatTree.chats) {
      if (chat.run?.worktreeId) {
        ids.add(chat.run.worktreeId)
      }
      for (const worker of [...chat.running, ...chat.finished]) {
        if (worker.worktreeId) {
          ids.add(worker.worktreeId)
        }
      }
    }
    for (const workers of extraFinished.values()) {
      for (const worker of workers) {
        if (worker.worktreeId) {
          ids.add(worker.worktreeId)
        }
      }
    }
    return ids
  }, [chatTree.chats, extraFinished])
  const repoWorktrees = useMemo(() => {
    const state = useAppStore.getState()
    const byRepo = selectWorktreesByRepo(state)
    const detectedByRepo = selectDetectedWorktreesByRepo(state)
    if (activeRepo && isGitRepoKind(activeRepo)) {
      return [
        ...(byRepo?.[activeRepo.id] ?? []),
        ...(detectedByRepo?.[activeRepo.id]?.worktrees ?? [])
      ]
    }
    // Bot homes are folder workspaces: they name no repo, so offer every known worktree.
    return [
      ...Object.values(byRepo ?? {}).flat(),
      ...Object.values(detectedByRepo ?? {}).flatMap((result) => result?.worktrees ?? [])
    ]
  }, [activeRepo])
  const repos = useAppStore((s) => s.repos)
  const repoById = useMemo(() => {
    const byId = new Map((repos ?? []).map((repo) => [repo.id, repo]))
    return byId
  }, [repos])
  const isLocalHostId = (hostId: WorktreeRowLike['hostId']): boolean =>
    !hostId || hostId === LOCAL_EXECUTION_HOST_ID
  const isSameOwner = useCallback(
    (row: WorktreeRowLike): boolean => {
      const rowRepo = repoById.get(row.repoId)
      const rowIsRemote = !!rowRepo?.connectionId || !isLocalHostId(row.hostId)
      const activeIsRemote = !!activeRepo?.connectionId || !isLocalHostId(activeWorktree?.hostId)
      return (
        (!rowIsRemote && !activeIsRemote) ||
        (rowIsRemote === activeIsRemote &&
          (rowRepo?.connectionId ?? null) === (activeRepo?.connectionId ?? null) &&
          (row.hostId ?? null) === (activeWorktree?.hostId ?? null))
      )
    },
    [repoById, activeRepo, activeWorktree]
  )
  // Chat rows the host's catalog still proves; a cleaned workspace leaves no row, so it never
  // shows, and the panel's own worktree is the home row instead of a candidate.
  const botChatCandidates = useMemo(
    () =>
      bot
        ? collectExplorerBotChatCandidateRows({
            activeWorktreeId,
            chatWorktreeIds,
            findRow: (id) => findWorktreeById(useAppStore.getState(), id)
          })
        : null,
    [bot, activeWorktreeId, chatWorktreeIds]
  )
  const browseChoices = useMemo(() => {
    if (!activeWorktree) {
      return []
    }
    return bot
      ? collectExplorerBotChatBrowseChoices({
          activeWorktree,
          candidates: botChatCandidates ?? [],
          isSameOwner
        })
      : collectExplorerBrowseChoices({ activeWorktree, repoWorktrees, isSameOwner })
  }, [activeWorktree, bot, botChatCandidates, repoWorktrees, isSameOwner])
  // Debug aid: inspect the picker's inputs from DevTools via window.__browseDebug.
  const debugWindow = window as unknown as { __browseDebug?: Record<string, unknown> }
  debugWindow.__browseDebug = {
    activeWorktreeId,
    botScoped: bot !== null,
    botChatCandidates: botChatCandidates?.length ?? null,
    activeRepoId: activeRepo?.id ?? null,
    activeRepoConn: activeRepo?.connectionId ?? null,
    activeWorktreeHostId: activeWorktree?.hostId ?? null,
    activeWorktreeRepoId: activeWorktree?.repoId ?? null,
    repoWorktreeCount: repoWorktrees?.length ?? 0,
    demoInRepoWorktrees: (repoWorktrees ?? []).some((row) => row.id.includes('demo-repo')),
    choicesCount: browseChoices.length,
    demoChoice: browseChoices.find((choice) => choice.label.includes('demo-repo')) ?? null
  }
  const browsedWorktree = resolveExplorerBrowseWorktree(
    pickedBrowseId,
    activeWorktreeId,
    bot ? (botChatCandidates ?? []) : repoWorktrees
  )
  const browsingOther = browsedWorktree !== null
  const handleBrowseWorktreePick = useCallback(
    (id: string) => {
      if (activeWorktreeId) {
        setBrowseFileExplorerWorktree(activeWorktreeId, id === HOME_BROWSE_WORKTREE_ID ? null : id)
      }
    },
    [activeWorktreeId]
  )
  return {
    browsedPath: explorerBrowseWorktreePath(browsedWorktree),
    browsingOther,
    browsedWorktreeId: browsedWorktree?.id ?? null,
    worktreeSwitcher:
      browseChoices.length > 1
        ? {
            choices: browseChoices,
            value: browsedWorktree?.id ?? HOME_BROWSE_WORKTREE_ID,
            onPick: handleBrowseWorktreePick
          }
        : null
  }
}
