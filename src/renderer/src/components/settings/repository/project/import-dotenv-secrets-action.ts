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
  listProjectSecretBindings,
  readProjectConfigOnHost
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
  readConfig?: () => Promise<ProjectConfig>
  updateProject: (
    projectId: string,
    updates: ProjectUpdateArgs['updates']
  ) => void | Promise<unknown>
  saveBinding: (binding: SecretBindingSaveInput, syncedConfig?: ProjectConfig) => Promise<void>
  hostId?: ExecutionHostId
  onBindingDeleted?: (bindingKey: string) => Promise<void>
}): Promise<void> {
  const { batch, project, readConfig, updateProject, saveBinding, hostId, onBindingDeleted } = args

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
  const hasPlainEnvVars = Object.keys(batch.envVars).length > 0
  const withoutSealed = (vars: Record<string, string> | undefined): Record<string, string> =>
    Object.fromEntries(Object.entries(vars ?? {}).filter(([name]) => !sealedNames.has(name)))

  const buildEnvPatch = (
    base: ProjectConfig,
    includePlainEnvVars: boolean
  ): Partial<ProjectConfig> => {
    const patch: Partial<ProjectConfig> = {}
    if ((!includePlainEnvVars || !hasPlainEnvVars) && batch.secrets.length === 0) {
      return patch
    }
    const plainVars = includePlainEnvVars ? batch.envVars : {}
    if (pathScope) {
      if (!includePlainEnvVars && !base.scopedEnvVars?.[pathScope]) {
        return patch
      }
      const nextScoped = { ...base.scopedEnvVars }
      const nextFolderVars = {
        ...withoutSealed(base.scopedEnvVars?.[pathScope]),
        ...plainVars
      }
      if (Object.keys(nextFolderVars).length === 0) {
        delete nextScoped[pathScope]
      } else {
        nextScoped[pathScope] = nextFolderVars
      }
      patch.scopedEnvVars = nextScoped
    } else {
      if (!includePlainEnvVars && !base.envVars) {
        return patch
      }
      patch.envVars = {
        ...withoutSealed(base.envVars),
        ...plainVars
      }
    }
    return patch
  }

  const readFreshConfig = async (): Promise<ProjectConfig> => {
    const fresh = readConfig
      ? await readConfig()
      : await readProjectConfigOnHost(project.id, hostId)
    if (fresh === undefined) {
      throw new Error('Could not read project configuration from host.')
    }
    return fresh
  }

  if (batch.secrets.length === 0) {
    const freshConfig = await readFreshConfig()
    const updated = await updateProject(project.id, {
      config: { ...freshConfig, ...buildEnvPatch(freshConfig, true) }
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
    (preBaseConfig.secretDeclarations ?? []).map((d) => [
      scopedSecretBindingKey(d.name, d.pathScope),
      d
    ])
  )
  const priorScopeVars = pathScope
    ? { ...preBaseConfig.scopedEnvVars?.[pathScope] }
    : { ...preBaseConfig.envVars }

  // Phase 1: commit declarations and remove superseded plaintext; publish new plain env vars only after bindings succeed.
  const preDecls = [...(preBaseConfig.secretDeclarations ?? [])]
  let needsDirectTransition = false
  for (const s of batch.secrets) {
    const prior = priorDeclByKey.get(scopedSecretBindingKey(s.name, pathScope))
    const keepSealed = s.agentExposure === 'sealed' || prior?.agentExposure === 'sealed'
    if (s.agentExposure === 'direct' && prior?.agentExposure === 'sealed') {
      needsDirectTransition = true
    }
    upsertDecl(
      preDecls,
      {
        ...(prior ?? { name: s.name, required: false }),
        ...(pathScope ? { pathScope } : {}),
        agentExposure: keepSealed ? 'sealed' : 'direct'
      },
      pathScope
    )
  }
  const preConfig: ProjectConfig = {
    ...preBaseConfig,
    secretDeclarations: preDecls,
    ...buildEnvPatch(preBaseConfig, false)
  }
  const preUpdated = await updateProject(project.id, { config: preConfig })
  if (preUpdated === false) {
    throw new Error('Could not save imported items.')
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
        preConfig
      )
      writtenBindingKeys.add(bindingKey)
      if (!knownExistingKeys.has(bindingKey)) {
        createdBindings.push(bindingKey)
      }
    }
    if (needsDirectTransition || hasPlainEnvVars) {
      const latestAfterWrite = await readFreshConfig()
      const finalConfig: ProjectConfig = {
        ...latestAfterWrite,
        ...(hasPlainEnvVars ? buildEnvPatch(latestAfterWrite, true) : {})
      }
      if (needsDirectTransition) {
        const finalDecls = [...(latestAfterWrite.secretDeclarations ?? [])]
        for (const s of batch.secrets) {
          if (s.agentExposure !== 'direct') {
            continue
          }
          const existing = finalDecls.find(
            (d) => d.name === s.name && (d.pathScope ?? '') === (pathScope ?? '')
          )
          upsertDecl(
            finalDecls,
            {
              ...(existing ?? { name: s.name, required: false }),
              ...(pathScope ? { pathScope } : {}),
              agentExposure: 'direct'
            },
            pathScope
          )
        }
        finalConfig.secretDeclarations = finalDecls
      }
      const finalUpdated = await updateProject(project.id, { config: finalConfig })
      if (finalUpdated === false) {
        throw new Error('Could not save imported items.')
      }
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
    let currentConfig: ProjectConfig
    try {
      currentConfig = await readFreshConfig()
    } catch {
      throw error
    }
    const rollbackDecls = [...(currentConfig.secretDeclarations ?? [])]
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
          upsertDecl(rollbackDecls, prior, pathScope)
        } else if (idx !== -1) {
          rollbackDecls.splice(idx, 1)
        }
      }
    }
    const touchedEnvKeys = new Set([...Object.keys(batch.envVars), ...sealedNames])
    const currentScopeVars = pathScope
      ? { ...currentConfig.scopedEnvVars?.[pathScope] }
      : { ...currentConfig.envVars }
    for (const key of touchedEnvKeys) {
      if (Object.hasOwn(priorScopeVars, key)) {
        currentScopeVars[key] = priorScopeVars[key]!
      } else {
        delete currentScopeVars[key]
      }
    }
    const nextScoped = pathScope ? { ...currentConfig.scopedEnvVars } : undefined
    if (nextScoped && pathScope) {
      if (Object.keys(currentScopeVars).length === 0) {
        delete nextScoped[pathScope]
      } else {
        nextScoped[pathScope] = currentScopeVars
      }
    }
    const envRollback: Partial<ProjectConfig> = nextScoped
      ? { scopedEnvVars: nextScoped }
      : { envVars: currentScopeVars }
    await Promise.resolve(
      updateProject(project.id, {
        config: { ...currentConfig, secretDeclarations: rollbackDecls, ...envRollback }
      })
    ).catch(() => {})
    throw error
  }
}
