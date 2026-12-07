import type {
  Project,
  ProjectConfig,
  ProjectUpdateArgs
} from '../../../../../../shared/project/project-types'
import { scopedSecretBindingKey } from '../../../../../../shared/project/secrets/secret-scope-matching'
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
}): Promise<void> {
  const { batch, project, latestConfig, updateProject, saveBinding } = args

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
        await window.api.cliVault.setGlobalSecretBinding({ name: s.name, literalValue: s.value })
      }
      await window.api.cliVault.saveGlobalSecretDeclarations({
        declarations: [...declMap.values()]
      })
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
  const updated = await updateProject(project.id, { config: nextConfig })
  if (updated === false) {
    throw new Error('Could not save imported items.')
  }
  for (const s of batch.secrets) {
    await saveBinding(
      {
        projectId: project.id,
        name: scopedSecretBindingKey(s.name, pathScope),
        kind: 'host-vault',
        literalValue: s.value
      },
      nextConfig
    )
  }
}
