import { useMemo } from 'react'
import { botGroupSessionIds } from '#shared/bots/groups/bot-group'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { resolveWorktreeExecutionHost } from '#shared/execution-host/worktree-execution-host-resolution'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { Worktree } from '#shared/worktree/types'
import type { PaletteChatName } from '@/components/cmd-j/palette-chat-names'
import { paletteChatId } from '@/components/cmd-j/palette-extra-results'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { botGroupRoomLabel } from '@/lib/bot-group-room-label'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import { getIndexedRepoExecutionHostLookup } from '@/lib/workspace/ownership/repo-owner-index'
import {
  getPaletteWorktreeExecutionHostId,
  resolvePaletteRepoForWorktree
} from '@/lib/workspace/search/palette-repo-resolution'
import type { WorktreeJumpPaletteStoreState } from '../state/use-worktree-jump-palette-store-state'
import type { WorktreeJumpPaletteWorktrees } from '../workspaces/use-worktree-jump-palette-worktrees'
import type { WorktreeJumpPaletteExtraResults } from './use-worktree-jump-palette-extra-results'
import type { WorktreeJumpPaletteFilter } from './use-worktree-jump-palette-filter'

type ByHost<T> = Record<string, Record<string, T | undefined> | undefined>
/** What a row says about its chat's workspace; a bot's or group's home goes by its owner's name. */
type ChatWorkspace = { name: string; repoName?: string; repoColor?: string }
type ChatRoom = { roomId: string; label: string; group: string }

export type PaletteChatPlacesInput = WorktreeJumpPaletteStoreState &
  WorktreeJumpPaletteFilter &
  WorktreeJumpPaletteWorktrees &
  WorktreeJumpPaletteExtraResults

/** Activity rebuilds these lists all the time; the same contents keep the same object. */
function useSameByValue<T>(value: T): T {
  const json = JSON.stringify(value)
  return useMemo<T>(() => JSON.parse(json), [json])
}

/** The computers whose chats can be listed, and where the current search may list them from. */
export function usePaletteChatPlaces({
  repos,
  workspaces,
  repoMap,
  repoByHostIdentity,
  searchScopeWorktrees,
  hidesPaletteWorkspace
}: PaletteChatPlacesInput) {
  const botsEnabled = useBotsEnabled()
  const bots = useBots(botsEnabled)
  const groups = useBotGroups(botsEnabled)
  const hostOf = useMemo(() => {
    const lookup = getIndexedRepoExecutionHostLookup(repos)
    return (workspace: Worktree): ExecutionHostId | null => {
      const owner = resolveWorktreeExecutionHost(lookup, workspace)
      const resolved = owner.kind === 'resolved' ? owner.hostId : null
      return getPaletteWorktreeExecutionHostId(workspace) ?? resolved
    }
  }, [repos])
  const hostIds = useMemo(
    () => [...new Set(workspaces.map(hostOf).filter((id) => id !== null))].sort(),
    [hostOf, workspaces]
  )
  const chatWorkspaces = useMemo(() => {
    const byHost: ByHost<ChatWorkspace> = {}
    for (const workspace of searchScopeWorktrees) {
      const hostId = hostOf(workspace)
      const owner = hidesPaletteWorkspace?.(workspace)
        ? [...bots, ...groups].find(
            (home) =>
              home.hostId === hostId && folderWorkspaceKey(home.folderWorkspaceId) === workspace.id
          )
        : null
      // A home nobody owns any more belonged to a deleted bot.
      if (!hostId || owner === undefined) {
        continue
      }
      const repo = resolvePaletteRepoForWorktree(workspace, repoMap, repoByHostIdentity)
      const onHost = byHost[hostId] ?? {}
      byHost[hostId] = onHost
      onHost[workspace.id] = owner
        ? { name: owner.name }
        : {
            name: resolveWorktreeDisplayName(workspace),
            repoName: repo?.displayName,
            repoColor: repo?.badgeColor
          }
    }
    return byHost
  }, [
    bots,
    groups,
    hidesPaletteWorkspace,
    hostOf,
    repoByHostIdentity,
    repoMap,
    searchScopeWorktrees
  ])
  const chatRooms = useMemo(() => {
    const byHost: ByHost<ChatRoom> = {}
    for (const group of groups) {
      const onHost = byHost[group.hostId] ?? {}
      byHost[group.hostId] = onHost
      for (const room of [group, ...(group.threads ?? [])]) {
        const label = botGroupRoomLabel(group, room === group ? undefined : room.id)
        for (const sessionId of botGroupSessionIds([room])) {
          onHost[sessionId] = { roomId: room.id, label, group: group.name }
        }
      }
    }
    return byHost
  }, [groups])
  const placeOf = useSameByValue(chatWorkspaces)
  const roomOf = useSameByValue(chatRooms)
  const chatOf = useMemo(() => {
    const room = (chat: PaletteChatName) => roomOf[chat.hostId]?.[chat.sessionId]
    return {
      room,
      workspace: (chat: PaletteChatName) => placeOf[chat.hostId]?.[chat.workspaceId],
      /** What opening it shows: a member's chat opens its group's room. */
      destination: (chat: PaletteChatName) =>
        paletteChatId(chat.hostId, room(chat)?.roomId ?? chat.sessionId)
    }
  }, [placeOf, roomOf])
  return { hostIds: useSameByValue(hostIds), chatOf }
}
