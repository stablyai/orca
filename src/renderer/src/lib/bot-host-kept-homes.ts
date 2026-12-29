// A paired server's bot and group homes, kept with its bots so their rows still show after a restart while it is away.
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { Bot } from '../../../shared/bot-types'
import {
  indexBotHomes,
  isBotHome,
  type BotHomeOwner
} from '../../../shared/bots/workspaces/bot-homes'
import { readKeptBotHostList, type KeptBotHome, type KeptBotHostList } from './bot-host-kept-lists'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'

function keptHome(workspace: FolderWorkspace): KeptBotHome {
  const { id, name, folderPath, executionHostId, projectGroupId, sortOrder } = workspace
  return { id, name, folderPath, executionHostId, projectGroupId, sortOrder }
}

/** The kept list's homes as the app lists them now; a home not loaded yet stays as kept. */
export function keptBotHomes(
  hostId: ExecutionHostId,
  list: KeptBotHostList,
  folderWorkspaces: readonly FolderWorkspace[]
): readonly KeptBotHome[] {
  const homeIds = new Set([
    ...list.bots.map((bot) => bot.folderWorkspaceId),
    ...list.groups.map((group) => group.folderWorkspaceId)
  ])
  const loaded = folderWorkspaces
    .filter(
      (workspace) => homeIds.has(workspace.id) && getRepoExecutionHostId(workspace) === hostId
    )
    .map(keptHome)
  const loadedIds = new Set(loaded.map((home) => home.id))
  return [
    ...loaded,
    ...list.homes.filter((home) => homeIds.has(home.id) && !loadedIds.has(home.id))
  ]
}

type HomeBot = Pick<Bot, 'folderWorkspaceId' | 'name' | 'hostId'>
type HomeCandidate = BotHomeOwner &
  ({ kind: 'kept'; owner: KeptBotHome } | { kind: 'shared'; owner: HomeBot })

/** A kept home as a row reads it: nothing unread, archived or active, since its server is away. */
function restoredHome(candidate: HomeCandidate): FolderWorkspace {
  const home =
    candidate.kind === 'kept'
      ? candidate.owner
      : {
          id: candidate.folderWorkspaceId,
          name: candidate.owner.name,
          folderPath: '',
          executionHostId: candidate.hostId,
          projectGroupId: '',
          sortOrder: 0
        }
  return {
    ...home,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    lastActivityAt: 0,
    createdAt: 0,
    updatedAt: 0
  }
}

function sharedBotsByHost(
  hostIds: readonly ExecutionHostId[],
  bots: readonly HomeBot[]
): Map<ExecutionHostId, HomeBot[]> | undefined {
  const ids = hostIds.filter(isSharedBotHost)
  if (!ids.length) {
    return undefined
  }
  const byHost = new Map<ExecutionHostId, HomeBot[]>()
  if (ids.length === 1) {
    const host = ids[0]!
    byHost.set(
      host,
      bots.filter((bot) => bot.hostId === host)
    )
  } else {
    for (const id of ids) {
      byHost.set(id, [])
    }
    for (const bot of bots) {
      byHost.get(bot.hostId)?.push(bot)
    }
  }
  return byHost
}

const MIN_FOLDERS_FOR_LOOKUP = 16

type HomeLookup = {
  hostId: ExecutionHostId
  folderWorkspaceId: string
  index: number
  missing?: WeakSet<readonly FolderWorkspace[]>
}
const homeLookups = new WeakMap<KeptBotHome | HomeBot, HomeLookup>()

function hasHome(folders: readonly FolderWorkspace[], candidate: HomeCandidate): boolean {
  if (folders.length < MIN_FOLDERS_FOR_LOOKUP) {
    for (const folder of folders) {
      if (isBotHome(folder, candidate)) {
        return true
      }
    }
    return false
  }

  // A hit is a position hint. A miss belongs to the exact immutable folder list.
  const { owner, hostId, folderWorkspaceId } = candidate
  let last = homeLookups.get(owner)
  if (!last || last.hostId !== hostId || last.folderWorkspaceId !== folderWorkspaceId) {
    last = { hostId, folderWorkspaceId, index: -1 }
    homeLookups.set(owner, last)
  }
  if (last.missing?.has(folders)) {
    return false
  }
  const previous = last.index >= 0 ? folders[last.index] : undefined
  if (previous && isBotHome(previous, candidate)) {
    return true
  }
  for (let i = 0; i < folders.length; i += 1) {
    if (isBotHome(folders[i]!, candidate)) {
      last.index = i
      return true
    }
  }
  last.missing ??= new WeakSet()
  last.missing.add(folders)
  return false
}

/** `folderWorkspaces` with each listed server's kept homes the store doesn't hold, as after a restart
 *  while it is away; and a shared agent's, until its host's own is loaded, so its row from Accept on
 *  never waits for the host's workspace list. */
export function withKeptBotHomes(
  folderWorkspaces: readonly FolderWorkspace[],
  hostIds: readonly ExecutionHostId[],
  bots: readonly HomeBot[]
): readonly FolderWorkspace[] {
  const candidates: HomeCandidate[] = []
  const byHost = sharedBotsByHost(hostIds, bots)
  for (const hostId of hostIds) {
    const kept = readKeptBotHostList(hostId)?.homes ?? []
    for (const home of kept) {
      candidates.push({ hostId, folderWorkspaceId: home.id, kind: 'kept', owner: home })
    }
    const shared = byHost?.get(hostId)
    if (!shared?.length) {
      continue
    }

    const known = kept.length ? new Set(kept.map((home) => home.id)) : undefined
    for (const bot of shared) {
      if (!known?.has(bot.folderWorkspaceId)) {
        candidates.push({
          hostId,
          folderWorkspaceId: bot.folderWorkspaceId,
          kind: 'shared',
          owner: bot
        })
      }
    }
  }
  if (!candidates.length) {
    return folderWorkspaces
  }

  // Short lists cost less to scan than to index.
  const loaded =
    candidates.length >= 4 && folderWorkspaces.length >= MIN_FOLDERS_FOR_LOOKUP
      ? indexBotHomes(candidates, folderWorkspaces)
      : undefined
  const missing: FolderWorkspace[] = []
  for (const candidate of candidates) {
    const existing = loaded
      ? loaded.get(candidate.folderWorkspaceId)?.get(candidate.hostId)
      : hasHome(folderWorkspaces, candidate)
    if (!existing) {
      missing.push(restoredHome(candidate))
    }
  }
  return missing.length === 0 ? folderWorkspaces : folderWorkspaces.concat(missing)
}
