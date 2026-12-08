import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type {
  Project,
  ProjectConfig,
  ProjectUpdateArgs
} from '../../../../../../shared/project/project-types'
import { scopedSecretBindingKey } from '../../../../../../shared/project/secrets/secret-scope-matching'
import {
  deleteProjectSecretBinding,
  listProjectSecretBindings
} from '@/lib/project-secrets/project-secret-host-client'
import type { DotenvImportBatch } from './ImportDotenvSecretsDialog'
import type { SecretBindingSaveInput } from './ProjectSecretBindingDialog'

export async function applyDotenvImportBatch(args: {
  batch: DotenvImportBatch
  project: Project
  latestConfig: ProjectConfig | undefined
  updateProject: (
    projectId: string,
    updates: ProjectUpdateArgs['updates']
  ) => void | Promise<unknown>
  saveBinding: (binding: SecretBindingSaveInput, syncedConfig?: ProjectConfig) => Promise<void>
  hostId?: ExecutionHostId
  onBindingDeleted?: (bindingKey: string) => Promise<void>
}): Promise<void> {
  const { batch, project, latestConfig, updateProject, saveBinding, hostId, onBindingDeleted } =
    args

  if (batch.scope === 'global') {
    const current = await window.api.cliVault.getGlobalSecrets()
    const sealedNames = new Set(batch.secrets.map((s) => s.name))
    if (batch.secrets.length > 0) {
      const declMap = new Map(current.secretDeclarations.map((d) => [d.name, d]))
      for (const s of batch.secrets) {
        declMap.set(s.name, {
          ...(declMap.get(s.name) ?? { name: s.name, required: false }),
          agentExposure: s.agentExposure
        })
      }
      await window.api.cliVault.saveGlobalSecretDeclarations({
        declarations: [...declMap.values()]
      })
      const existingGlobalBindings = new Set(current.bindings.map((b) => b.name))
      const createdGlobalBindings: string[] = []
      const writtenGlobalNames = new Set<string>()
      try {
        for (const s of batch.secrets) {
          await window.api.cliVault.setGlobalSecretBinding({ name: s.name, literalValue: s.value })
          writtenGlobalNames.add(s.name)
          if (!existingGlobalBindings.has(s.name)) {
            createdGlobalBindings.push(s.name)
          }
        }
      } catch (error) {
        const deletedGlobalNames = new Set<string>()
        for (const name of createdGlobalBindings) {
          const deleted = await window.api.cliVault
            .deleteGlobalSecretBinding({ name })
            .then(() => true)
            .catch(() => false)
          if (deleted) {
            deletedGlobalNames.add(name)
          }
        }
        const rollbackDecls = new Map(current.secretDeclarations.map((d) => [d.name, d]))
        for (const s of batch.secrets) {
          if (
            s.agentExposure === 'sealed' &&
            writtenGlobalNames.has(s.name) &&
            !deletedGlobalNames.has(s.name)
          ) {
            rollbackDecls.set(s.name, {
              ...(rollbackDecls.get(s.name) ?? { name: s.name, required: false }),
              agentExposure: 'sealed'
            })
          }
        }
        await window.api.cliVault
          .saveGlobalSecretDeclarations({ declarations: [...rollbackDecls.values()] })
          .catch(() => {})
        throw error
      }
    }
    const hasOverlappingPlain = batch.secrets.some((s) => Object.hasOwn(current.envVars, s.name))
    if (Object.keys(batch.envVars).length > 0 || hasOverlappingPlain) {
      const remainingEnv = Object.fromEntries(
        Object.entries(current.envVars).filter(([name]) => !sealedNames.has(name))
      )
      await window.api.cliVault.saveGlobalEnvVars({
        envVars: { ...remainingEnv, ...batch.envVars }
      })
    }
    return
  }

  const pathScope = batch.scope === 'folder' ? batch.pathScope : undefined
  const sealedNames = new Set(batch.secrets.map((s) => s.name))
  const withoutSealed = (vars: Record<string, string> | undefined): Record<string, string> =>
    Object.fromEntries(Object.entries(vars ?? {}).filter(([name]) => !sealedNames.has(name)))
  const existingDecls = [...(latestConfig?.secretDeclarations ?? [])]
  for (const s of batch.secrets) {
    const idx = existingDecls.findIndex(
      (d) => d.name === s.name && (d.pathScope ?? '') === (pathScope ?? '')
    )
    const nextDecl = {
      ...(idx !== -1 ? existingDecls[idx]! : { name: s.name, required: false }),
      ...(pathScope ? { pathScope } : {}),
      agentExposure: s.agentExposure
    }
    if (idx !== -1) {
      existingDecls[idx] = nextDecl
    } else {
      existingDecls.push(nextDecl)
    }
  }
  const envPatch: Partial<ProjectConfig> = {}
  if (Object.keys(batch.envVars).length > 0 || batch.secrets.length > 0) {
    if (pathScope) {
      const nextScoped = { ...latestConfig?.scopedEnvVars }
      const nextFolderVars = {
        ...withoutSealed(latestConfig?.scopedEnvVars?.[pathScope]),
        ...batch.envVars
      }
      if (Object.keys(nextFolderVars).length === 0) {
        delete nextScoped[pathScope]
      } else {
        nextScoped[pathScope] = nextFolderVars
      }
      envPatch.scopedEnvVars = nextScoped
    } else {
      envPatch.envVars = {
        ...withoutSealed(latestConfig?.envVars),
        ...batch.envVars
      }
    }
  }
  const nextConfig: ProjectConfig = {
    ...latestConfig,
    secretDeclarations: existingDecls,
    ...envPatch
  }
  const knownExistingKeys =
    batch.secrets.length > 0
      ? new Set((await listProjectSecretBindings(project.id, hostId)).map((b) => b.name))
      : null
  // Persist declarations before writing values so sealed secrets are never exposed under a prior direct declaration.
  const updated = await updateProject(project.id, { config: nextConfig })
  if (updated === false) {
    throw new Error('Could not save imported items.')
  }
  if (batch.secrets.length === 0) {
    return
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
        nextConfig
      )
      writtenBindingKeys.add(bindingKey)
      if (knownExistingKeys && !knownExistingKeys.has(bindingKey)) {
        createdBindings.push(bindingKey)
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
    const rollbackDecls = [...(latestConfig?.secretDeclarations ?? [])]
    for (const s of batch.secrets) {
      const bindingKey = scopedSecretBindingKey(s.name, pathScope)
      if (
        s.agentExposure === 'sealed' &&
        writtenBindingKeys.has(bindingKey) &&
        !deletedBindingKeys.has(bindingKey)
      ) {
        const idx = rollbackDecls.findIndex(
          (d) => d.name === s.name && (d.pathScope ?? '') === (pathScope ?? '')
        )
        const protectedDecl = {
          ...(idx !== -1 ? rollbackDecls[idx]! : { name: s.name, required: false }),
          ...(pathScope ? { pathScope } : {}),
          agentExposure: 'sealed' as const
        }
        if (idx !== -1) {
          rollbackDecls[idx] = protectedDecl
        } else {
          rollbackDecls.push(protectedDecl)
        }
      }
    }
    await Promise.resolve(
      updateProject(project.id, {
        config: { ...latestConfig, secretDeclarations: rollbackDecls }
      })
    ).catch(() => {})
    throw error
  }
}
