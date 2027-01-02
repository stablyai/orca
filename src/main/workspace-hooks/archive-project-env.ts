import { lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { resolveHookCommandSourcePolicy } from '#shared/workspace-setup/hooks/hook-command-source-policy'
import type { WorkspaceHookOwner } from '#shared/workspace-setup/hooks/workspace-hook-owner'
import type { ProjectHostSetup } from '#shared/project/project-types'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'

export type ArchiveProjectStore = Pick<RuntimeStore, 'getRepo'> & {
  parts: { projects: Pick<RuntimeStore['parts']['projects'], 'getProjectOwner'> }
}

export async function archiveProjectEnv(
  store: ArchiveProjectStore | undefined,
  repo: WorkspaceHookOwner,
  script: string,
  cwd: string
): Promise<{ env: Record<string, string>; isCurrent: () => boolean } | undefined> {
  if (!store || getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
    return undefined
  }
  // A shared script and a local command can execute in one shell. Only inject into local-only commands.
  const { id: repoId, path } = repo
  const localOnly = (owner: WorkspaceHookOwner) =>
    owner.hookSettings?.scripts.archive?.trim() === script &&
    resolveHookCommandSourcePolicy(owner.hookSettings.commandSourcePolicy, {
      hasLocalScript: true
    }) === 'local-only'
  if (!localOnly(repo)) {
    return undefined
  }
  const authorized = (setup: ProjectHostSetup) => {
    const current = store.getRepo(repoId)
    return (
      setup.hostId === LOCAL_EXECUTION_HOST_ID &&
      setup.path === path &&
      current?.path === path &&
      getRepoExecutionHostId(current) === LOCAL_EXECUTION_HOST_ID &&
      localOnly(current)
    )
  }
  const grant = store.parts.projects.getProjectOwner(repoId)
  if (!grant || !authorized(grant.setup)) {
    return undefined
  }
  // Store records are mutable. Capture the grant before resolving project values.
  const { id, updatedAt } = grant.project
  let bindingsCurrent: (() => boolean) | undefined
  const checkout = await archiveCheckoutIdentity(cwd)
  const { resolveProjectRuntimeContext } =
    await import('../runtime/project-context/project-runtime-context-resolver')
  const { env, project } = await resolveProjectRuntimeContext({
    store: {
      getRepo: store.getRepo.bind(store),
      getProjects: () => [grant.project],
      getProjectHostSetups: () => [grant.setup]
    },
    repoId,
    principal: { kind: 'user-terminal' },
    loadHooks: async (path) => (await import('./hooks')).loadHooksAsync(path),
    stage: 'runtime',
    resolveSecrets: async (params) => {
      const { getHostProjectSecretBindingStore } =
        await import('../credentials/project-secrets/host-project-secret-binding-store')
      const bindings = getHostProjectSecretBindingStore()
      const generation = bindings.bindingGeneration(id)
      bindingsCurrent = () =>
        generation !== undefined && bindings.bindingGeneration(id) === generation
      return bindings.resolveEnv(params)
    },
    timeoutMs: 3500
  })
  const hasValues = Object.keys(env).length > 0
  const isCurrent = () => {
    const current = grant.current()
    return (
      current?.project.id === id &&
      authorized(current.setup) &&
      (!hasValues || (current.project.updatedAt === updatedAt && (bindingsCurrent?.() ?? true)))
    )
  }
  if (project?.id !== id || checkout !== (await archiveCheckoutIdentity(cwd)) || !isCurrent()) {
    throw new Error('Project or archive command changed. Review the settings and retry removal.')
  }
  if (
    Object.entries(env).some(
      ([key, value]) => key.includes('=') || key.includes('\0') || value.includes('\0')
    )
  ) {
    throw new Error('Invalid archive environment')
  }
  return { env, isCurrent }
}

async function archiveCheckoutIdentity(cwd: string): Promise<string> {
  const dir = await lstat(cwd, { bigint: true })
  const marker = await lstat(join(cwd, '.git'), { bigint: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        return null
      }
      throw error
    }
  )
  if (!dir.isDirectory() || marker?.isSymbolicLink()) {
    throw new Error('Invalid archive checkout')
  }
  return JSON.stringify([
    await realpath(cwd),
    String(dir.dev),
    String(dir.ino),
    String(dir.birthtimeNs),
    String(marker?.ino),
    String(marker?.ctimeNs)
  ])
}
