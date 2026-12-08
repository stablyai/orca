import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type {
  Project,
  ProjectConfig,
  ProjectSecretDeclaration,
  ProjectUpdateArgs
} from '../../../../../../shared/project/project-types'
import {
  normalizeSecretPathScope,
  scopedSecretBindingKey
} from '../../../../../../shared/project/secrets/secret-scope-matching'
import {
  deleteProjectSecretBinding,
  listProjectSecretBindings
} from '@/lib/project-secrets/project-secret-host-client'
import type { DotenvImportBatch } from './ImportDotenvSecretsDialog'
import { applyGlobalDotenvImportBatch } from './import-dotenv-global-action'
import type { SecretBindingSaveInput } from './ProjectSecretBindingDialog'

function upsertDecl(
  decls: ProjectSecretDeclaration[],
  next: ProjectSecretDeclaration,
  pathScope: string | undefined
): void {
  const idx = decls.findIndex(
    (d) => d.name === next.name && (d.pathScope ?? '') === (pathScope ?? '')
  )
  if (idx !== -1) {
    decls[idx] = next
  } else {
    decls.push(next)
  }
}

export async function applyDotenvImportBatch(args: {
  batch: DotenvImportBatch
  project: Project
  latestConfig: ProjectConfig | undefined
  getLatestConfig?: () => ProjectConfig | undefined
  updateProject: (
    projectId: string,
    updates: ProjectUpdateArgs['updates']
  ) => void | Promise<unknown>
  saveBinding: (binding: SecretBindingSaveInput, syncedConfig?: ProjectConfig) => Promise<void>
  hostId?: ExecutionHostId
  onBindingDeleted?: (bindingKey: string) => Promise<void>
}): Promise<void> {
  const {
    batch,
    project,
    latestConfig,
    getLatestConfig,
    updateProject,
    saveBinding,
    hostId,
    onBindingDeleted
  } = args

  if (batch.scope === 'global') {
    await applyGlobalDotenvImportBatch(batch)
    return
  }

  const rawPathScope = batch.scope === 'folder' ? batch.pathScope : undefined
  const pathScope = rawPathScope?.trim() ? normalizeSecretPathScope(rawPathScope) : undefined
  if (rawPathScope?.trim() && !pathScope) {
    throw new Error(`Invalid folder scope path "${rawPathScope}".`)
  }
  const sealedNames = new Set(batch.secrets.map((s) => s.name))
  const withoutSealed = (vars: Record<string, string> | undefined): Record<string, string> =>
    Object.fromEntries(Object.entries(vars ?? {}).filter(([name]) => !sealedNames.has(name)))

  const buildEnvPatch = (base: ProjectConfig | undefined): Partial<ProjectConfig> => {
    const patch: Partial<ProjectConfig> = {}
    if (Object.keys(batch.envVars).length === 0 && batch.secrets.length === 0) {
      return patch
    }
    if (pathScope) {
      const nextScoped = { ...base?.scopedEnvVars }
      const nextFolderVars = {
        ...withoutSealed(base?.scopedEnvVars?.[pathScope]),
        ...batch.envVars
      }
      if (Object.keys(nextFolderVars).length === 0) {
        delete nextScoped[pathScope]
      } else {
        nextScoped[pathScope] = nextFolderVars
      }
      patch.scopedEnvVars = nextScoped
    } else {
      patch.envVars = {
        ...withoutSealed(base?.envVars),
        ...batch.envVars
      }
    }
    return patch
  }

  const readFreshConfig = async (): Promise<ProjectConfig | undefined> => {
    try {
      const listed = await window.api?.projects?.list?.()
      if (Array.isArray(listed)) {
        const fresh = listed.find((p) => p.id === project.id)
        if (fresh) {
          return fresh.config
        }
      }
    } catch {
      // Fall back to renderer store state if IPC listing is unavailable.
    }
    return getLatestConfig?.() ?? latestConfig
  }

  if (batch.secrets.length === 0) {
    const freshConfig = await readFreshConfig()
    const updated = await updateProject(project.id, {
      config: { ...freshConfig, ...buildEnvPatch(freshConfig) }
    })
    if (updated === false) {
      throw new Error('Could not save imported items.')
    }
    return
  }

  const knownExistingKeys = new Set(
    (await listProjectSecretBindings(project.id, hostId)).map((b) => b.name)
  )

  const preBaseConfig = await readFreshConfig()
  const priorDeclByKey = new Map(
    (preBaseConfig?.secretDeclarations ?? []).map((d) => [
      scopedSecretBindingKey(d.name, d.pathScope),
      d
    ])
  )

  // Phase 1: save protective (`sealed`) declarations before writing values; keep existing sealed declarations sealed until replacement writes succeed.
  const preDecls = [...(preBaseConfig?.secretDeclarations ?? [])]
  let needsPreSave = false
  for (const s of batch.secrets) {
    if (s.agentExposure === 'sealed') {
      const prior = priorDeclByKey.get(scopedSecretBindingKey(s.name, pathScope))
      upsertDecl(
        preDecls,
        {
          ...(prior ?? { name: s.name, required: false }),
          ...(pathScope ? { pathScope } : {}),
          agentExposure: 'sealed'
        },
        pathScope
      )
      needsPreSave = true
    }
  }
  const preConfig: ProjectConfig = { ...preBaseConfig, secretDeclarations: preDecls }
  if (needsPreSave) {
    const preUpdated = await updateProject(project.id, { config: preConfig })
    if (preUpdated === false) {
      throw new Error('Could not save imported items.')
    }
  }

  const createdBindings: string[] = []
  const writtenBindingKeys = new Set<string>()
  try {
    for (const s of batch.secrets) {
      const bindingKey = scopedSecretBindingKey(s.name, pathScope)
      await saveBinding(
        {
          projectId: project.id,
          name: bindingKey,
          kind: 'host-vault',
          literalValue: s.value
        },
        needsPreSave ? preConfig : preBaseConfig
      )
      writtenBindingKeys.add(bindingKey)
      if (!knownExistingKeys.has(bindingKey)) {
        createdBindings.push(bindingKey)
      }
    }
    // Phase 3: merge final declarations (including `direct` transitions) and env patch onto the latest config.
    const latestAfterWrite = await readFreshConfig()
    const finalDecls = [...(latestAfterWrite?.secretDeclarations ?? [])]
    for (const s of batch.secrets) {
      const existing = finalDecls.find(
        (d) => d.name === s.name && (d.pathScope ?? '') === (pathScope ?? '')
      )
      upsertDecl(
        finalDecls,
        {
          ...(existing ?? { name: s.name, required: false }),
          ...(pathScope ? { pathScope } : {}),
          agentExposure: s.agentExposure
        },
        pathScope
      )
    }
    const finalUpdated = await updateProject(project.id, {
      config: {
        ...latestAfterWrite,
        secretDeclarations: finalDecls,
        ...buildEnvPatch(latestAfterWrite)
      }
    })
    if (finalUpdated === false) {
      throw new Error('Could not save imported items.')
    }
  } catch (error) {
    const deletedBindingKeys = new Set<string>()
    for (const bindingKey of createdBindings) {
      const deleted = await deleteProjectSecretBinding(project.id, bindingKey, hostId)
        .then(async () => {
          await onBindingDeleted?.(bindingKey).catch(() => {})
          return true
        })
        .catch(() => false)
      if (deleted) {
        deletedBindingKeys.add(bindingKey)
      }
    }
    // Conflict-aware rollback: re-read latest config so concurrent updates to unrelated keys are preserved.
    const currentConfig = await readFreshConfig()
    const rollbackDecls = [...(currentConfig?.secretDeclarations ?? [])]
    for (const s of batch.secrets) {
      const bindingKey = scopedSecretBindingKey(s.name, pathScope)
      if (
        s.agentExposure === 'sealed' &&
        writtenBindingKeys.has(bindingKey) &&
        !deletedBindingKeys.has(bindingKey)
      ) {
        const existing = rollbackDecls.find(
          (d) => d.name === s.name && (d.pathScope ?? '') === (pathScope ?? '')
        )
        upsertDecl(
          rollbackDecls,
          {
            ...(existing ?? { name: s.name, required: false }),
            ...(pathScope ? { pathScope } : {}),
            agentExposure: 'sealed'
          },
          pathScope
        )
      } else {
        const prior = priorDeclByKey.get(bindingKey)
        const idx = rollbackDecls.findIndex(
          (d) => d.name === s.name && (d.pathScope ?? '') === (pathScope ?? '')
        )
        if (prior) {
          if (idx !== -1) {
            rollbackDecls[idx] = prior
          } else {
            rollbackDecls.push(prior)
          }
        } else if (idx !== -1) {
          rollbackDecls.splice(idx, 1)
        }
      }
    }
    await Promise.resolve(
      updateProject(project.id, {
        config: { ...currentConfig, secretDeclarations: rollbackDecls }
      })
    ).catch(() => {})
    throw error
  }
}
