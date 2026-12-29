import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import {
  getRepoExecutionHostId,
  isNativeLocalLocation
} from '#shared/execution-host/execution-host'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { MoveChat, MoveWorkspace } from '#shared/rpc-contract/workspace-chat-migration'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { isBotsProjectGroup } from '../../bots/workspaces/bot-home'
import { chatPersonOf } from '../../bots/team-share/chat-tab-person'
import { portableText } from '../../bots/migration/migration-bundle'
import { requireStructuredHost } from '../../bots/hosts/bot-structured-host'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

type Entry = { workspace: MoveWorkspace; id: string; path: string }
export async function workspaceCatalog(runtime: OrcaRuntimeService, installation: string) {
  const store = runtime.parts.host.requireStore()
  const groups = new Map(store.getProjectGroups().map((g) => [g.id, g]))
  const repos = new Map(store.getRepos().map((r) => [r.id, r]))
  const homes = new Set(store.getBotsIncludingPending().map((bot) => bot.folderWorkspaceId))
  const entries: Entry[] = []
  function add(id: string, path: string, kind: MoveWorkspace['kind'], label: string) {
    const key = createHash('sha256')
      .update(JSON.stringify([installation, id, path]))
      .digest('hex')
      .slice(0, 32)
    entries.push({ id, path, workspace: { key, kind, label: portableText(label).slice(0, 240) } })
  }
  for (const f of store.getFolderWorkspaces()) {
    const group = groups.get(f.projectGroupId)
    if (
      homes.has(f.id) ||
      f.botOwner ||
      getRepoExecutionHostId(f) !== 'local' ||
      !group ||
      isBotsProjectGroup(group)
    ) {
      continue
    }
    add(folderWorkspaceKey(f.id), f.folderPath, 'folder', `${group.name} / ${f.name}`)
  }
  for (const w of await runtime.parts.catalog.listResolvedWorktrees()) {
    const repo = repos.get(w.repoId)
    if (
      !repo ||
      w.botOwner ||
      getRepoExecutionHostId(repo) !== 'local' ||
      (w.hostId && w.hostId !== 'local')
    ) {
      continue
    }
    add(
      w.id,
      w.path,
      'worktree',
      `${repo.displayName} / ${w.displayName || w.git.branch || 'Checkout'}`
    )
  }
  return entries
}

export async function requireDestination(
  runtime: OrcaRuntimeService,
  installation: string,
  key: string
) {
  const matches = (await workspaceCatalog(runtime, installation)).filter(
    (entry) => entry.workspace.key === key
  )
  const entry = matches[0]
  if (matches.length !== 1 || !(await stat(entry.path).catch(() => null))?.isDirectory()) {
    throw new Error('Destination workspace is missing or unavailable.')
  }
  return entry
}

export async function sourceCatalog(
  runtime: OrcaRuntimeService,
  installation: string,
  workspaceId?: string
) {
  const host = await requireStructuredHost(runtime)
  const entries = await workspaceCatalog(runtime, installation)
  const byId = new Map(entries.map((e) => [e.id, e.workspace]))
  const bots = runtime.parts.bots.records.list()
  const chats: MoveChat[] = []
  for (const record of host.deps.store.listConversations()) {
    const workspace = byId.get(record.location.workspaceId)
    const id = record.sessionId
    if (
      !workspace ||
      !isNativeLocalLocation(record.location) ||
      isBotGroupMemberSession(id) ||
      chatPersonOf(runtime, bots, id).starter !== 'owner'
    ) {
      continue
    }
    chats.push({
      id,
      workspace: workspace.key,
      agent: record.provider,
      title: portableText(record.conversationName ?? '').slice(0, 240),
      archived: !host.deps.store.isSessionTabVisible(id)
    })
  }
  const used = new Set(chats.map((c) => c.workspace))
  return {
    current: workspaceId ? byId.get(workspaceId)?.key : undefined,
    chats,
    workspaces: entries.map((e) => e.workspace).filter((w) => used.has(w.key))
  }
}
