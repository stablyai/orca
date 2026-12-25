import { finishSeatRestriction } from './workspace-seat-restriction'
import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import { homedir } from 'node:os'
import { isTooBroadToPreTrust } from '../../shared/agent-launch/permissions/workspace-pretrust-scope'
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import { z } from 'zod'
import type { BotGroup } from '../../shared/bots/bot-group'
import { isFolderWorkspaceInstanceId, splitWorktreeIdForFilesystem } from '../../shared/worktree/id'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  readWorkspace,
  setWorkspace,
  type WorkspaceTarget,
  type WorkspaceAuthority
} from '../runtime/orchestration/db/bot-groups/bot-group-workspace'
import type { BotGroupRuntime } from './bot-group-runtime'
import { botsRootFolder } from './bot-home'
import { installWorkspaceHost, verifyWorkspaceExecutionOnDisk } from './bot-workspace-execution'

type Folder = { id: string; name: string; path: string; kind: WorkspaceTarget['kind'] }
const local = (row: { connectionId?: string | null; executionHostId?: string | null }) =>
  !row.connectionId && (row.executionHostId ?? 'local') === 'local'
function outside(root: string, path: string) {
  const rel = relative(root, path)
  return isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)
}

export function readOnlyWorkspaceOrLookSession(
  lookAround: { botOfLook: (id: string) => unknown; botOfTidyUp: (id: string) => unknown },
  id: string
): 'look-around' | 'reply-only' | null {
  if (id.startsWith('bot-group-member-workspace-ro-') || lookAround.botOfTidyUp(id) !== null) {
    return 'reply-only'
  }
  return lookAround.botOfLook(id) !== null ? 'look-around' : null
}

// The desktop owner's local catalog supplies metadata only. Never take a path from RPC.
export function catalog(groups: BotGroupRuntime) {
  const store = groups.runtime.requireStore()
  const entries: Folder[] = []
  const home = botsRootFolder()
  function add(entry: Folder) {
    if (
      entry.name.trim() &&
      !isTooBroadToPreTrust(entry.path, [homedir()]) &&
      isAbsolute(entry.path) &&
      outside(home, entry.path) &&
      outside(entry.path, home)
    ) {
      entries.push(entry)
    }
  }
  for (const f of store.getFolderWorkspaces?.() ?? []) {
    if (
      !local(f) ||
      f.isArchived ||
      f.orcadRetained ||
      f.taskFolderExtraRoots?.length ||
      f.taskFolderMembers?.length ||
      !z.uuid().safeParse(f.id).success
    ) {
      continue
    }
    add({ id: `folder:${f.id}`, name: f.name, path: f.folderPath, kind: 'folder' })
  }
  const repos = store.getRepos().filter((r) => local(r) && r.kind === 'folder')
  for (const [id, meta] of Object.entries(store.getAllWorktreeMetaForHost?.('local') ?? {})) {
    if (meta.isArchived || !isFolderWorkspaceInstanceId(id)) {
      continue
    }
    const parsed = splitWorktreeIdForFilesystem(id)
    const repo = repos.find((r) => r.id === parsed?.repoId && r.path === parsed.worktreePath)
    if (repo) {
      add({
        id,
        name: meta.displayName || repo.displayName,
        path: repo.path,
        kind: 'folder-project'
      })
    }
  }
  return entries.filter((row) => entries.filter((f) => f.id === row.id).length === 1)
}

async function available(path: string): Promise<boolean> {
  try {
    const [canonical, stats] = await Promise.all([realpath(path), stat(path, { bigint: true })])
    return canonical === path && stats.isDirectory()
  } catch {
    return false
  }
}

// For now only Codex Ask can be proved to use the same read-only, on-request policy as
// an explicit same-agent worker. A missing record, a pending policy switch or a different
// live mode is not evidence of consent. A not-yet-created execution inherits its seat.
function policy(groups: BotGroupRuntime, serviceId: string) {
  const bot = (id: string) =>
    groups.runtime.bots
      .list()
      .find(
        (b) =>
          b.id === id &&
          b.hostId === 'local' &&
          !b.paused &&
          b.agent === 'codex' &&
          b.permissionMode === 'ask'
      )
  const canManage = (g: BotGroup) => g.hostId === 'local' && groups.runtime.bots.enabled()
  const authority: WorkspaceAuthority = {
    serviceId,
    canManage,
    resolve: (t) => {
      const row = catalog(groups).find((f) => f.id === t.id && f.kind === t.kind)
      return row && { path: row.path, local: true, visible: true, isHome: false }
    },
    canExecute: (group, id, _target, seat, session) => {
      const member = bot(id)
      const host = getStructuredAgentSessionHost()
      if (!canManage(group) || !member || !host || group.remoteMembers?.length) {
        return false
      }
      const confirmed = (s: string, required: boolean) => {
        // A read-only bot session cannot be converted into a new Ask session.
        const look = groups.runtime.lookAround
        if (!look) {
          throw new BotFailureError('groupWorkspaceUnknown')
        }
        if (look.botOfLook(s) !== null || look.botOfTidyUp(s) !== null) {
          throw new BotFailureError('groupWorkspaceReadOnly')
        }
        const store = host.deps.store
        if (store.deletedChats.hasSession(s) || store.isSessionUnreadable(s)) {
          return false
        }
        const r = store.getRecord(s)
        if (!r) {
          if (required || store.getConversation(s)) {
            throw new BotFailureError('groupWorkspaceUnknown')
          }
          return true
        }
        const launch = host.reads.childLaunchPermissionMode(s)
        const running = host.deps.adapter.runningPermissionMode?.(s)
        return (
          r.provider === member.agent &&
          r.permissionMode === 'ask' &&
          r.location.workspaceId === `folder:${member.folderWorkspaceId}` &&
          r.location.executionHostId === 'local' &&
          (!launch || launch === 'ask') &&
          (host.reads.hasLiveChild(s) === false || running === 'ask') &&
          (!running || running === 'ask') &&
          !host.deps.adapter.permissionModeRequiresAcquisition?.(s, 'ask')
        )
      }
      return confirmed(seat, true) && confirmed(session, false)
    }
  }
  installWorkspaceHost(groups.db, {
    ...authority,
    botHome: (id) => {
      const b = bot(id)
      return b ? { workspaceId: `folder:${b.folderWorkspaceId}`, agent: b.agent } : undefined
    },
    allowWorker: (id, agent) => !!bot(id) && agent === 'codex'
  })
  return authority
}
export async function authorityOf(groups: BotGroupRuntime) {
  const service = await groups.runtime.readStoreInstallationId()
  if (!service) {
    throw new Error('Cannot verify this device.')
  }
  return policy(groups, service)
}

export async function checkExisting(groups: BotGroupRuntime, id: string, path: string) {
  const row = await groups.runtime.showManagedTerminalWorkspace(`id:${id}`, 'local').catch(() => {
    throw new Error('The selected folder is unavailable.')
  })
  if (row.id !== id || row.path !== path || (row.hostId ?? 'local') !== 'local') {
    throw new Error('The selected folder changed.')
  }
}

export async function verifyExecutionDirectory(groups: BotGroupRuntime, sessionId: string) {
  await authorityOf(groups)
  const { route } = await verifyWorkspaceExecutionOnDisk(groups.db, sessionId)
  await checkExisting(groups, route.target.id, route.target.path)
  await verifyWorkspaceExecutionOnDisk(groups.db, sessionId)
}
export async function workspaceChoices(groups: BotGroupRuntime, groupId: string) {
  const authority = await authorityOf(groups)
  const group = groups.store.get(groupId)
  if (!authority.canManage(group)) {
    throw new Error('Group management permission is required.')
  }
  const saved = readWorkspace(groups.db, groupId)
  const hostId = authority.serviceId
  if (saved.revision && saved.serviceId !== hostId) {
    throw new Error('The original device is offline.')
  }
  const device = groups.runtime.readMachineName()
  const candidates = group.remoteMembers?.length
    ? []
    : catalog(groups).filter((row) => row.id !== `folder:${group.folderWorkspaceId}`)
  const availability = await Promise.all(candidates.map((row) => available(row.path)))
  const folders = candidates
    .filter((_, index) => availability[index])
    .map(({ id, name, path }) => ({ hostId, id, name, path, device }))
  // An instance id can itself contain the old path. Never return a removed directory.
  const target = saved.target
  const visible = target && folders.find((row) => row.id === target.id && row.path === target.path)
  let valid = false
  if (visible && target) {
    try {
      const stats = await stat(visible.path, { bigint: true })
      valid = String(stats.dev) === target.device && String(stats.ino) === target.inode
    } catch {
      valid = false
    }
  }
  return {
    pendingStop: !!groups.db.db
      .prepare('SELECT 1 FROM bot_workspace_restrictions WHERE group_id=? AND pending=1')
      .get(groupId),
    readOnlySeats: saved.target?.readOnlySeats ?? [],
    revision: saved.revision,
    folders,
    target: target ? { hostId, id: valid ? target.id : 'unavailable' } : null
  }
}
export async function saveGroupWorkspace(
  groups: BotGroupRuntime,
  input: {
    groupId: string
    readOnlySeats?: string[]
    expected: number
    target: { hostId: string; id: string } | null
  }
) {
  const authority = await authorityOf(groups)
  const { groupId, target, expected } = input
  let value: WorkspaceTarget | null = null
  if (target) {
    const row = catalog(groups).find((f) => f.id === target.id)
    if (
      !row ||
      target.hostId !== authority.serviceId ||
      groups.store.get(groupId).remoteMembers?.length
    ) {
      throw new Error('This local folder is unavailable.')
    }
    await checkExisting(groups, row.id, row.path)
    value = { serviceId: authority.serviceId, id: row.id, kind: row.kind }
  }
  let committed = false
  try {
    const saved = await setWorkspace(
      groups,
      authority,
      groupId,
      value,
      expected,
      input.readOnlySeats,
      async (ticket) => {
        committed = true
        groups.changed(groupId)
        await finishSeatRestriction(groups, groupId, ticket)
      }
    )
    groups.changed(groupId)
    return { revision: saved.revision }
  } catch (error) {
    if (error instanceof Error && error.message === 'conflict') {
      return { conflict: true as const }
    }
    const stopped = groups.db.db
      .prepare('SELECT 1 FROM bot_workspace_restrictions WHERE group_id=? AND pending=1')
      .get(groupId)
    if (committed && stopped && readWorkspace(groups.db, groupId).revision === expected + 1) {
      groups.changed(groupId)
      return { revision: expected + 1, pendingStop: true }
    }
    throw error
  }
}
