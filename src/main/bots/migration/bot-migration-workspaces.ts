// Workspace inventory export and safe remote-identity matching for cross-computer bot migration.
import type { Bot } from '../../../shared/bot-types'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  normalizeBotRepoRemoteIdentity,
  type BotMigrationWorkspaceLink
} from '../../../shared/bots/bot-migration'
import type { BotMoveWorkspaceResolutionInput } from '../../../shared/rpc-contract/bots-move-params'
import { getRepoIdFromWorktreeId, getWorktreePathBasenameFromId } from '../../../shared/worktree/id'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { resolveRuntimeStore } from './bot-migration-host-info'

export type WorkspaceMigrationRuntime = {
  requireStore?: () => RuntimeStore
  migrationStore?: RuntimeStore | null
  listRepos: () => readonly Pick<Repo, 'id' | 'displayName' | 'gitRemoteIdentity' | 'upstream'>[]
  listProjects: () => readonly Pick<
    Project,
    'id' | 'gitRemoteIdentity' | 'providerIdentity' | 'sourceRepoIds'
  >[]
  listAutomations?: () => readonly {
    id: string
    bot?: { botId: string } | null
    workspaceId?: string | null
  }[]
}

function projectRemoteIdentity(
  runtime: Pick<WorkspaceMigrationRuntime, 'listProjects' | 'listRepos'>,
  projectId: string | undefined,
  repoId?: string
): string | null {
  const repos = runtime.listRepos()
  if (repoId) {
    const repo = repos.find((entry) => entry.id === repoId)
    const fromRepo = normalizeBotRepoRemoteIdentity(repo?.gitRemoteIdentity?.remoteUrl)
    if (fromRepo) {
      return fromRepo
    }
    if (repo?.upstream) {
      return normalizeBotRepoRemoteIdentity(
        `https://github.com/${repo.upstream.owner}/${repo.upstream.repo}`
      )
    }
  }
  if (projectId) {
    const project = runtime.listProjects().find((entry) => entry.id === projectId)
    const fromProject = normalizeBotRepoRemoteIdentity(project?.gitRemoteIdentity?.remoteUrl)
    if (fromProject) {
      return fromProject
    }
    if (project?.providerIdentity) {
      const host = project.providerIdentity.host ?? 'github.com'
      return normalizeBotRepoRemoteIdentity(
        `https://${host}/${project.providerIdentity.owner}/${project.providerIdentity.repo}`
      )
    }
    for (const srcId of project?.sourceRepoIds ?? []) {
      const repo = repos.find((entry) => entry.id === srcId)
      const fromSrc = normalizeBotRepoRemoteIdentity(repo?.gitRemoteIdentity?.remoteUrl)
      if (fromSrc) {
        return fromSrc
      }
    }
  }
  return null
}

/** Collects a bot's linked non-home workspaces using safe repo-remote identities (never raw checkouts). */
export function collectBotLinkedWorkspaces(
  runtime: WorkspaceMigrationRuntime,
  bot: Bot,
  sourceHostLabel: string,
  extraChatWorkspaceIds: readonly string[] = []
): BotMigrationWorkspaceLink[] {
  const links = new Map<string, BotMigrationWorkspaceLink>()
  const store = resolveRuntimeStore(runtime)
  const folders = store?.getFolderWorkspaces?.() ?? []
  const worktreeMeta = store?.getAllWorktreeMeta?.() ?? {}
  const automations = (runtime.listAutomations?.() ?? []).filter(
    (entry) => entry.bot?.botId === bot.id
  )

  const addWorkspaceRef = (workspaceId: string | null | undefined) => {
    if (!workspaceId || workspaceId === bot.folderWorkspaceId) {
      return
    }
    const parsedKey = parseWorkspaceKey(workspaceId)
    const cleanId = parsedKey?.type === 'folder' ? parsedKey.folderWorkspaceId : workspaceId
    if (cleanId === bot.folderWorkspaceId || links.has(workspaceId)) {
      return
    }
    const folder = folders.find((entry) => entry.id === cleanId || entry.id === workspaceId)
    if (folder) {
      links.set(workspaceId, {
        sourceWorkspaceId: folder.id,
        sourceKind: 'folder',
        name: folder.name,
        repoRemoteIdentity: projectRemoteIdentity(runtime, folder.projectId),
        sourceHostLabel,
        branchHint: null
      })
      return
    }
    const meta = worktreeMeta[workspaceId]
    const repoId = getRepoIdFromWorktreeId(workspaceId)
    const repo = runtime.listRepos().find((entry) => entry.id === repoId)
    const pushRemote = normalizeBotRepoRemoteIdentity(meta?.pushTarget?.remoteUrl)
    const remoteIdentity = pushRemote ?? projectRemoteIdentity(runtime, undefined, repo?.id)
    const displayName =
      meta?.displayName ??
      repo?.displayName ??
      (getWorktreePathBasenameFromId(workspaceId) || workspaceId)
    links.set(workspaceId, {
      sourceWorkspaceId: workspaceId,
      sourceKind: 'worktree',
      name: displayName,
      repoRemoteIdentity: remoteIdentity,
      sourceHostLabel,
      branchHint: meta?.pushTarget?.branchName ?? null
    })
  }

  // 1. Folder workspaces explicitly owned by or bound to this bot (excluding its Home).
  for (const folder of folders) {
    if (folder.botOwner?.botId === bot.id && folder.id !== bot.folderWorkspaceId) {
      addWorkspaceRef(folder.id)
    }
  }

  // 2. Workspaces referenced in automations belonging to this bot.
  for (const automation of automations) {
    if (automation.workspaceId) {
      addWorkspaceRef(automation.workspaceId)
    }
  }

  // 3. Workspaces referenced by non-home bot chats.
  for (const workspaceId of extraChatWorkspaceIds) {
    addWorkspaceRef(workspaceId)
  }

  // 4. Workspaces on paired computers handed to this bot.
  for (const handed of bot.handedPairedWorkspaces ?? []) {
    const id = `${handed.environmentId}:${handed.worktreeId}`
    if (!links.has(id)) {
      links.set(id, {
        sourceWorkspaceId: handed.worktreeId,
        sourceKind: 'handed-paired',
        name: handed.worktreeId,
        repoRemoteIdentity: null,
        sourceHostLabel: handed.environmentId,
        branchHint: null
      })
    }
  }

  return [...links.values()]
}

export type DestinationWorkspaceCandidateMatch = {
  sourceWorkspaceId: string
  sourceName: string
  repoRemoteIdentity: string | null
  matchedTargets: {
    workspaceId: string
    name: string
    kind: 'worktree' | 'folder'
    repoRemoteIdentity: string | null
  }[]
}

/** Finds safe destination workspace candidates strictly by canonical git remote identity. */
export function findDestinationWorkspaceCandidates(
  runtime: Pick<
    WorkspaceMigrationRuntime,
    'requireStore' | 'migrationStore' | 'listRepos' | 'listProjects'
  >,
  linkedWorkspaces: readonly BotMigrationWorkspaceLink[]
): DestinationWorkspaceCandidateMatch[] {
  const store = resolveRuntimeStore(runtime)
  const destFolders = store?.getFolderWorkspaces?.() ?? []
  const destWorktreeMeta = store?.getAllWorktreeMeta?.() ?? {}

  type DestTarget = {
    workspaceId: string
    name: string
    kind: 'worktree' | 'folder'
    repoRemoteIdentity: string | null
  }
  const available: DestTarget[] = []

  for (const [wtId, meta] of Object.entries(destWorktreeMeta)) {
    const repoId = getRepoIdFromWorktreeId(wtId)
    const remote =
      normalizeBotRepoRemoteIdentity(meta?.pushTarget?.remoteUrl) ??
      projectRemoteIdentity(runtime, undefined, repoId)
    if (!remote) {
      continue
    }
    available.push({
      workspaceId: wtId,
      name: meta?.displayName ?? (getWorktreePathBasenameFromId(wtId) || wtId),
      kind: 'worktree',
      repoRemoteIdentity: remote
    })
  }
  for (const folder of destFolders) {
    if (folder.botOwner) {
      continue
    }
    const remote = projectRemoteIdentity(runtime, folder.projectId)
    if (!remote) {
      continue
    }
    available.push({
      workspaceId: folder.id,
      name: folder.name,
      kind: 'folder',
      repoRemoteIdentity: remote
    })
  }

  return linkedWorkspaces.map((link) => {
    const matchedTargets = link.repoRemoteIdentity
      ? available.filter((target) => target.repoRemoteIdentity === link.repoRemoteIdentity)
      : []
    return {
      sourceWorkspaceId: link.sourceWorkspaceId,
      sourceName: link.name,
      repoRemoteIdentity: link.repoRemoteIdentity,
      matchedTargets
    }
  })
}

/** Applies explicit owner attach decisions and leaves unattached links explicitly detached. */
export function resolveLinkedWorkspaceDecisions(
  linkedWorkspaces: readonly BotMigrationWorkspaceLink[],
  candidates: readonly DestinationWorkspaceCandidateMatch[],
  resolutions: readonly BotMoveWorkspaceResolutionInput[] | undefined
): {
  workspaceIdMap: Record<string, string>
  workspaceKindMap: Record<string, 'git-worktree' | 'folder'>
  resolvedLinks: BotMigrationWorkspaceLink[]
  unresolvedLinks: BotMigrationWorkspaceLink[]
} {
  const workspaceIdMap: Record<string, string> = {}
  const workspaceKindMap: Record<string, 'git-worktree' | 'folder'> = {}
  const resolvedLinks: BotMigrationWorkspaceLink[] = []
  const unresolvedLinks: BotMigrationWorkspaceLink[] = []
  const resBySource = new Map((resolutions ?? []).map((r) => [r.sourceWorkspaceId, r]))
  const candBySource = new Map(candidates.map((c) => [c.sourceWorkspaceId, c]))

  for (const link of linkedWorkspaces) {
    const choice = resBySource.get(link.sourceWorkspaceId)
    const candidate = candBySource.get(link.sourceWorkspaceId)
    if (choice?.action === 'attach' && choice.targetWorkspaceId) {
      const target = candidate?.matchedTargets.find(
        (t) => t.workspaceId === choice.targetWorkspaceId
      )
      if (!target) {
        throw new Error(
          `Cannot attach workspace "${link.name}" to target "${choice.targetWorkspaceId}" without matching repository identity.`
        )
      }
      workspaceIdMap[link.sourceWorkspaceId] = target.workspaceId
      workspaceKindMap[link.sourceWorkspaceId] =
        target.kind === 'worktree' ? 'git-worktree' : 'folder'
      resolvedLinks.push({
        ...link,
        status: 'attached',
        targetWorkspaceId: target.workspaceId,
        targetName: target.name
      })
    } else {
      const detached: BotMigrationWorkspaceLink = {
        ...link,
        status: 'detached',
        targetWorkspaceId: null,
        targetName: null
      }
      resolvedLinks.push(detached)
      unresolvedLinks.push(detached)
    }
  }

  return { workspaceIdMap, workspaceKindMap, resolvedLinks, unresolvedLinks }
}
