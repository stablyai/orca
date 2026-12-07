import path from 'node:path'
import { getAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import {
  isRepoOnCatalogHost,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  AiMemoryCreateProjectParams,
  AiMemoryEmptyParams,
  AiMemoryExportParams,
  AiMemoryGetStatusParams,
  AiMemoryImportParams,
  AiMemoryLinkRepoParams,
  AiMemoryMaintenanceParams,
  AiMemoryProjectRefParams,
  AiMemoryReadPageParams,
  AiMemorySearchParams,
  AiMemorySetupParams,
  AiMemoryUnlinkRepoParams,
  AiMemoryUpdateConfigParams,
  AiMemoryWritePageParams
} from '../../../../../shared/rpc-contract/ai-memory-params'
import { AiMemoryService, type OrcaKnownRepo } from '../../../../ai-memory/ai-memory-service'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { defineMethod, type RpcContext } from '../../core'

const isLocalHost = (executionHostId: string | null | undefined): boolean =>
  executionHostId == null || parseExecutionHostId(executionHostId)?.kind === 'local'

function buildGroupNameMap(
  groups: readonly { id: string; name: string; parentGroupId?: string | null }[]
): Map<string, string> {
  const byId = new Map(groups.map((group) => [group.id, group]))
  const resolved = new Map<string, string>()
  for (const group of groups) {
    const parts: string[] = [group.name]
    let parentId = group.parentGroupId
    const visited = new Set([group.id])
    while (parentId && !visited.has(parentId)) {
      visited.add(parentId)
      const parent = byId.get(parentId)
      if (!parent) {
        break
      }
      parts.unshift(parent.name)
      parentId = parent.parentGroupId
    }
    resolved.set(group.id, parts.join(' / '))
  }
  return resolved
}

function collectHostKnownRepos(runtime: OrcaRuntimeService): OrcaKnownRepo[] {
  const store = runtime.requireStore()
  const groupNames = buildGroupNameMap(store.getProjectGroups?.() ?? [])
  const repos = store
    .getRepos()
    .filter(isRepoOnCatalogHost)
    .map((repo) => ({
      id: repo.id,
      name: repo.displayName,
      path: repo.path,
      isFolderWorkspace: repo.kind === 'folder',
      projectGroupId: repo.projectGroupId ?? null,
      projectGroupName: repo.projectGroupId ? (groupNames.get(repo.projectGroupId) ?? null) : null
    }))
  const folders = (store.getFolderWorkspaces?.() ?? [])
    .filter((folder) => !folder.connectionId && isLocalHost(folder.executionHostId))
    .map((folder) => ({
      id: folder.id,
      name: path.basename(folder.folderPath) || folder.id,
      path: folder.folderPath,
      isFolderWorkspace: true,
      projectGroupId: folder.projectGroupId ?? null,
      projectGroupName: folder.projectGroupId
        ? (groupNames.get(folder.projectGroupId) ?? null)
        : null
    }))
  return [...repos, ...folders]
}

const servicesByRuntime = new WeakMap<OrcaRuntimeService, AiMemoryService>()

function getAiMemoryService(ctx: RpcContext): AiMemoryService {
  const existing = servicesByRuntime.get(ctx.runtime)
  if (existing) {
    return existing
  }
  const service = new AiMemoryService(getAppEnvironment().getPath('userData'), () =>
    collectHostKnownRepos(ctx.runtime)
  )
  servicesByRuntime.set(ctx.runtime, service)
  return service
}

export const AI_MEMORY_METHODS = [
  defineMethod({
    name: 'aiMemory.getBootstrapSnapshot',
    permission: 'workspace',
    share: 'not-shared',
    params: AiMemoryEmptyParams,
    handler: (_params, ctx) => getAiMemoryService(ctx).getBootstrapSnapshot()
  }),
  defineMethod({
    name: 'aiMemory.updateConfig',
    permission: 'settings-write',
    share: 'not-shared',
    params: AiMemoryUpdateConfigParams,
    handler: (params, ctx) => getAiMemoryService(ctx).updateConfig(params)
  }),
  defineMethod({
    name: 'aiMemory.getStatus',
    permission: 'workspace',
    share: 'not-shared',
    params: AiMemoryGetStatusParams,
    handler: (params, ctx) => getAiMemoryService(ctx).getStatus(params.providerConfig)
  }),
  defineMethod({
    name: 'aiMemory.listProjects',
    permission: 'workspace',
    share: 'not-shared',
    params: AiMemoryEmptyParams,
    handler: (_params, ctx) => getAiMemoryService(ctx).listProjects()
  }),
  defineMethod({
    name: 'aiMemory.createProject',
    permission: 'workspace',
    share: 'not-shared',
    params: AiMemoryCreateProjectParams,
    handler: (params, ctx) =>
      getAiMemoryService(ctx).createProject(params.workspace, params.project, params.repoPath)
  }),
  defineMethod({
    name: 'aiMemory.linkRepo',
    permission: 'workspace',
    share: 'not-shared',
    params: AiMemoryLinkRepoParams,
    handler: (params, ctx) => getAiMemoryService(ctx).linkRepo(params)
  }),
  defineMethod({
    name: 'aiMemory.unlinkRepo',
    permission: 'workspace',
    share: 'not-shared',
    params: AiMemoryUnlinkRepoParams,
    handler: (params, ctx) => getAiMemoryService(ctx).unlinkRepo(params)
  }),
  defineMethod({
    name: 'aiMemory.listPages',
    permission: 'workspace',
    share: 'not-shared',
    params: AiMemoryProjectRefParams,
    handler: (params, ctx) => getAiMemoryService(ctx).listPages(params.workspace, params.project)
  }),
  defineMethod({
    name: 'aiMemory.readPage',
    permission: 'workspace',
    share: 'not-shared',
    params: AiMemoryReadPageParams,
    handler: (params, ctx) =>
      getAiMemoryService(ctx).readPage(params.workspace, params.project, params.path)
  }),
  defineMethod({
    name: 'aiMemory.writePage',
    permission: 'workspace',
    share: 'not-shared',
    params: AiMemoryWritePageParams,
    handler: (params, ctx) => getAiMemoryService(ctx).writePage(params)
  }),
  defineMethod({
    name: 'aiMemory.deletePage',
    permission: 'workspace',
    share: 'not-shared',
    params: AiMemoryReadPageParams,
    handler: (params, ctx) =>
      getAiMemoryService(ctx).deletePage(params.workspace, params.project, params.path)
  }),
  defineMethod({
    name: 'aiMemory.search',
    permission: 'workspace',
    share: 'not-shared',
    params: AiMemorySearchParams,
    handler: (params, ctx) =>
      getAiMemoryService(ctx).search(params.workspace, params.project, params.query, params.limit)
  }),
  defineMethod({
    name: 'aiMemory.exportMemory',
    permission: 'workspace',
    share: 'not-shared',
    params: AiMemoryExportParams,
    handler: (params, ctx) => getAiMemoryService(ctx).exportMemory(params)
  }),
  defineMethod({
    name: 'aiMemory.importMemory',
    permission: 'workspace',
    share: 'not-shared',
    params: AiMemoryImportParams,
    handler: (params, ctx) => getAiMemoryService(ctx).importMemory(params)
  }),
  defineMethod({
    name: 'aiMemory.runMaintenance',
    permission: 'workspace',
    share: 'not-shared',
    params: AiMemoryMaintenanceParams,
    handler: (params, ctx) =>
      getAiMemoryService(ctx).runMaintenance(params.workspace, params.project, params.action)
  }),
  defineMethod({
    name: 'aiMemory.runSetup',
    permission: 'settings-write',
    share: 'not-shared',
    params: AiMemorySetupParams,
    handler: (params, ctx) => getAiMemoryService(ctx).runSetup(params.action)
  })
] as const
