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
    if (Object.keys(batch.envVars).length > 0) {
      await window.api.cliVault.saveGlobalEnvVars({
        envVars: { ...current.envVars, ...batch.envVars }
      })
    }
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
    return
  }

  const pathScope = batch.scope === 'folder' ? batch.pathScope : undefined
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
  const nextConfig: ProjectConfig = {
    ...latestConfig,
    secretDeclarations: existingDecls,
    ...(Object.keys(batch.envVars).length > 0
      ? pathScope
        ? {
            scopedEnvVars: {
              ...latestConfig?.scopedEnvVars,
              [pathScope]: {
                ...latestConfig?.scopedEnvVars?.[pathScope],
                ...batch.envVars
              }
            }
          }
        : {
            envVars: {
              ...latestConfig?.envVars,
              ...batch.envVars
            }
          }
      : {})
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
