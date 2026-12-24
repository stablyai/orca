import { hasConfirmedNoGitCheckoutAtRoot } from '../../git/repositories/discovery/git-checkout-absence'
import {
  readGitWorktreeRootCommands,
  runGitRepoCommands
} from '../../git/repositories/discovery/repo-detection-command'
import { localGitRuntimeDistro } from '../../git/command-runner/host-routing/local-git-runtime-route'
import { realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { normalizeRuntimePathForLocalPlatform } from '../../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { wslMappedDriveDistroForPath } from '../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  getRepoMainWorktreeId,
  splitWorktreeIdForFilesystem,
  composeWorktreeId
} from '../../../shared/worktree/id'
import { readAllWorktreeMetaForHost } from '../../persistence/host-qualified-worktree-meta'
import type { Store } from '../../persistence/loading-store/store'
import {
  probeGitRepo,
  isRepoRootOrTrackedFolder,
  type GitRepoRegistrationInfo
} from '../../git/repositories/discovery/repo-detection'
import { awaitWindowsHostGitEnvironmentReady } from '../../git/command-runner/host-routing/windows-host-git-environment'
import {
  findExactRepoOwner,
  hasConflictingStoredWorktreeOwner
} from '../worktrees/listing/worktree-host-ownership'
import {
  isLocalBotHomeDirectory,
  listedBotHomePaths
} from '../../workspaces/cleanup/chat-history/deleted-bot-home-paths'

type Entry = {
  path: string
  workspaceId: string
  repoId?: string
  excluded?: boolean
  privateRoot?: boolean
  checkout?: boolean
}
// Linux 上规范等价的 Unicode 名称可以指向不同目录。
function normalized(path: string) {
  return normalizeRuntimePathForLocalPlatform(path, process.platform)
}
// UNC 与映射到 WSL 的盘符不能当作本机普通项目注册。
export function localThreadPath(path: string) {
  return isAbsolute(path) && !parseWslUncPath(path) && !wslMappedDriveDistroForPath(path)
}
// 路径别名必须唯一。受保护的目录同时排除其全部后代。
export async function resolveThreadFolderEntry(rows: Entry[], real: string) {
  const matches = new Map<string, Entry>()
  for (let offset = 0; offset < rows.length; offset += 32) {
    await Promise.all(
      rows.slice(offset, offset + 32).map(async (row) => {
        if (!localThreadPath(row.path)) {
          return
        }
        const root = await realpath(row.path).catch((error: unknown) => {
          if (isDefinitiveAbsence(error)) {
            return row.path
          }
          throw error
        })
        const delta = relative(root, real)
        if (
          row.privateRoot &&
          !isAbsolute(delta) &&
          delta !== '..' &&
          !delta.startsWith(`..${sep}`)
        ) {
          throw new Error('thread_folder_excluded')
        }
        if (normalized(root) !== normalized(real)) {
          return
        }
        if (row.excluded) {
          throw new Error('thread_folder_excluded')
        }
        if (!matches.get(row.workspaceId)?.checkout) {
          matches.set(row.workspaceId, row)
        }
      })
    )
  }
  if (matches.size > 1) {
    throw new Error('thread_folder_ambiguous')
  }
  return matches.values().next().value
}
// 捕获影响路径复用的完整清单，在最终发布时同步比对。
export function threadFolderSnapshot(store: Store, groupHomes: readonly string[]) {
  const repos = store.getRepos().filter((repo) => getRepoExecutionHostId(repo) === 'local')
  const rows: Entry[] = repos.map((repo) => ({
    workspaceId: getRepoMainWorktreeId(repo),
    path: repo.path,
    repoId: repo.id,
    checkout: true,
    excluded: !findExactRepoOwner(store, repo.id, 'local')
  }))
  for (const path of listedBotHomePaths(store)) {
    rows.push({ path, workspaceId: path, privateRoot: true })
  }
  const homes = new Set([
    ...groupHomes,
    ...(store.getBotsIncludingPending?.() ?? store.getBots()).map((bot) => bot.folderWorkspaceId)
  ])
  const groups = new Map(store.getProjectGroups().map((group) => [group.id, group]))
  for (const folder of store.getFolderWorkspaces()) {
    const group = groups.get(folder.projectGroupId)
    if (
      getRepoExecutionHostId(folder) !== 'local' ||
      (group && getRepoExecutionHostId(group) !== 'local')
    ) {
      continue
    }
    rows.push({
      path: folder.folderPath,
      workspaceId: folderWorkspaceKey(folder.id),
      excluded: !group || folder.isArchived || !!folder.orcadRetained,
      privateRoot: homes.has(folder.id) || !!folder.botOwner || !!folder.orchestrationProvenance
    })
  }
  const byId = new Map(repos.map((repo) => [repo.id, repo]))
  for (const meta of [store.getAllWorktreeMeta(), readAllWorktreeMetaForHost(store, 'local')]) {
    for (const [id, row] of Object.entries(meta)) {
      const parsed = splitWorktreeIdForFilesystem(id)
      if (!parsed || (row.hostId && row.hostId !== 'local')) {
        continue
      }
      const repo = byId.get(parsed.repoId)
      if (!repo) {
        continue
      }
      const entry = {
        workspaceId: id,
        repoId: repo.id,
        excluded: row.isArchived || hasConflictingStoredWorktreeOwner(store, repo, [id]),
        privateRoot: !!row.botOwner || !!row.orchestrationProvenance
      }
      rows.push({ ...entry, path: parsed.worktreePath, checkout: true })
      if (row.taskFolderRoot) {
        rows.push({ ...entry, path: row.taskFolderRoot })
      }
    }
  }
  return { rows, byId, generation: JSON.stringify([repos.map(({ id, kind }) => [id, kind]), rows]) }
}

// 确认期间任何目录变动都要求重新选择，不能沿用上次的项目身份。
export function checkThreadFolderVersion(expected: string, actual: string) {
  if (expected !== actual) {
    throw new Error('thread_folder_changed')
  }
}

// 查完整主机目录，包括未加载的工作树和归档行，不依赖选择器的可见行。
export async function probeThreadFolder(store: Store, real: string, groupHomes: readonly string[]) {
  if (!localThreadPath(real) || isLocalBotHomeDirectory(real)) {
    throw new Error('thread_folder_unavailable')
  }
  const { rows, byId, generation } = threadFolderSnapshot(store, groupHomes)
  const existing = await resolveThreadFolderEntry(rows, real)
  await awaitWindowsHostGitEnvironmentReady({ cwd: real })
  const info = await inspectThreadCheckout(real)
  // 父仓跟踪的子目录仍可独立注册为普通项目。已核对别名、所有权及排除项，只复用精确匹配。
  if (
    existing &&
    (!existing.repoId || byId.get(existing.repoId)?.kind === 'folder') &&
    !info.ownershipError &&
    (!info.isRepo || normalized(info.rootPath) !== normalized(real))
  ) {
    return {
      workspaceId: existing.workspaceId,
      repoId: existing.repoId,
      kind: 'folder' as const,
      generation
    }
  }
  const kind = threadRegistrationKind(info, real)
  if (existing) {
    const repo = existing.repoId ? byId.get(existing.repoId) : undefined
    if (
      repo &&
      existing.checkout &&
      ((repo.kind ?? 'git') !== kind ||
        (!!info.mainRepoPath && existing.workspaceId === getRepoMainWorktreeId(repo)))
    ) {
      throw new Error('thread_folder_changed')
    }
    if (info.mainRepoPath) {
      const main = await resolveThreadFolderEntry(rows, await realpath(info.mainRepoPath))
      if (!existing.repoId || main?.repoId !== existing.repoId) {
        throw new Error('thread_worktree_unavailable')
      }
    }
    return { workspaceId: existing.workspaceId, repoId: existing.repoId, kind, generation }
  }
  if (info.mainRepoPath) {
    const main = await resolveThreadFolderEntry(rows, await realpath(info.mainRepoPath))
    if (!main?.repoId || byId.get(main.repoId)?.kind === 'folder') {
      throw new Error('thread_worktree_unavailable')
    }
    return {
      generation,
      kind,
      repoId: main.repoId,
      workspaceId: composeWorktreeId(main.repoId, real)
    }
  }
  return { kind, generation }
}

// Git 拒绝所有权或选中的只是仓库子目录时，禁止以普通目录绕过检查。
export function threadRegistrationKind(info: GitRepoRegistrationInfo, real: string) {
  if (info.ownershipError || (info.isRepo && normalized(info.rootPath) !== normalized(real))) {
    throw new Error('thread_folder_ownership')
  }
  return info.isRepo ? ('git' as const) : ('folder' as const)
}

// 使用相同的 Git 探测命令，禁用同步 marker 回退。无法确认无仓库时不允许降级注册。
export async function inspectThreadCheckout(path: string): Promise<GitRepoRegistrationInfo> {
  if (localGitRuntimeDistro(path)) {
    throw new Error('thread_folder_unavailable')
  }
  const probe = await runGitRepoCommands(probeGitRepo(path, true))
  if (probe.ownershipError) {
    throw new Error('thread_folder_ownership')
  }
  if (
    probe.result !== 'repo' ||
    (probe.insideWorkTree && !(await runGitRepoCommands(isRepoRootOrTrackedFolder(path))))
  ) {
    if (!(await hasConfirmedNoGitCheckoutAtRoot(path))) {
      throw new Error('thread_folder_unavailable')
    }
    return { isRepo: false, rootPath: path, mainRepoPath: null }
  }
  if (!probe.insideWorkTree || !probe.gitDir || !probe.commonDir) {
    throw new Error('thread_worktree_unavailable')
  }
  const [root, git, common] = await Promise.all([
    runGitRepoCommands(readGitWorktreeRootCommands(path)),
    realpath(resolve(path, probe.gitDir)),
    realpath(resolve(path, probe.commonDir))
  ])
  if (!root || (git !== common && basename(common) !== '.git')) {
    throw new Error('thread_worktree_unavailable')
  }
  return {
    isRepo: true,
    rootPath: await realpath(root),
    mainRepoPath: git === common ? null : dirname(common)
  }
}
