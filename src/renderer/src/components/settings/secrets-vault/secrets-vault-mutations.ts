import type { GlobalSecretsSnapshot } from '../../../../../preload/api/cli-vault/cli-vault-api'
import type { Project, ProjectConfig } from '../../../../../shared/project/project-types'
import { scopedSecretBindingKey } from '../../../../../shared/project/secrets/secret-scope-matching'
import type { SecretsBulkAction, SecretScopeRow } from './SecretsScopeGroupCard'

export async function toggleGlobalSecretRow(
  snapshot: GlobalSecretsSnapshot,
  row: SecretScopeRow
): Promise<void> {
  if (row.kind === 'secret') {
    const next = snapshot.secretDeclarations.map((d) =>
      d.name === row.name
        ? { ...d, agentExposure: row.sealed ? ('direct' as const) : ('sealed' as const) }
        : d
    )
    await window.api.cliVault.saveGlobalSecretDeclarations({ declarations: next })
    return
  }
  const nextEnv = { ...snapshot.envVars }
  delete nextEnv[row.name]
  await window.api.cliVault.saveGlobalEnvVars({ envVars: nextEnv })
  await window.api.cliVault.setGlobalSecretBinding({ name: row.name, literalValue: row.value })
  const nextDecls = [
    ...snapshot.secretDeclarations.filter((d) => d.name !== row.name),
    { name: row.name, required: false, agentExposure: 'sealed' as const }
  ]
  await window.api.cliVault.saveGlobalSecretDeclarations({ declarations: nextDecls })
}

export async function deleteGlobalSecretRow(
  snapshot: GlobalSecretsSnapshot,
  row: SecretScopeRow
): Promise<void> {
  if (row.kind === 'secret') {
    await window.api.cliVault.deleteGlobalSecretBinding({ name: row.name })
    await window.api.cliVault.saveGlobalSecretDeclarations({
      declarations: snapshot.secretDeclarations.filter((d) => d.name !== row.name)
    })
    return
  }
  const nextEnv = { ...snapshot.envVars }
  delete nextEnv[row.name]
  await window.api.cliVault.saveGlobalEnvVars({ envVars: nextEnv })
}

export async function applyGlobalBulkAction(
  snapshot: GlobalSecretsSnapshot,
  action: SecretsBulkAction,
  selected: readonly SecretScopeRow[]
): Promise<void> {
  const secretNames = new Set(selected.filter((r) => r.kind === 'secret').map((r) => r.name))
  const envSelected = selected.filter(
    (r): r is Extract<SecretScopeRow, { kind: 'env' }> => r.kind === 'env'
  )
  if (action === 'delete') {
    for (const name of secretNames) {
      await window.api.cliVault.deleteGlobalSecretBinding({ name })
    }
    if (secretNames.size > 0) {
      await window.api.cliVault.saveGlobalSecretDeclarations({
        declarations: snapshot.secretDeclarations.filter((d) => !secretNames.has(d.name))
      })
    }
    if (envSelected.length > 0) {
      const nextEnv = { ...snapshot.envVars }
      for (const r of envSelected) {
        delete nextEnv[r.name]
      }
      await window.api.cliVault.saveGlobalEnvVars({ envVars: nextEnv })
    }
    return
  }
  if (action === 'shield') {
    const declMap = new Map(snapshot.secretDeclarations.map((d) => [d.name, d]))
    for (const name of secretNames) {
      const existing = declMap.get(name)
      if (existing) {
        declMap.set(name, { ...existing, agentExposure: 'sealed' })
      }
    }
    if (envSelected.length > 0) {
      const nextEnv = { ...snapshot.envVars }
      for (const r of envSelected) {
        delete nextEnv[r.name]
        await window.api.cliVault.setGlobalSecretBinding({ name: r.name, literalValue: r.value })
        declMap.set(r.name, { name: r.name, required: false, agentExposure: 'sealed' })
      }
      await window.api.cliVault.saveGlobalEnvVars({ envVars: nextEnv })
    }
    await window.api.cliVault.saveGlobalSecretDeclarations({ declarations: [...declMap.values()] })
    return
  }
  if (action === 'allow-agent' && secretNames.size > 0) {
    const nextDecls = snapshot.secretDeclarations.map((d) =>
      secretNames.has(d.name) ? { ...d, agentExposure: 'direct' as const } : d
    )
    await window.api.cliVault.saveGlobalSecretDeclarations({ declarations: nextDecls })
  }
}

export async function deleteAllGlobalSecrets(snapshot: GlobalSecretsSnapshot): Promise<void> {
  for (const d of snapshot.secretDeclarations) {
    await window.api.cliVault.deleteGlobalSecretBinding({ name: d.name })
  }
  await window.api.cliVault.saveGlobalSecretDeclarations({ declarations: [] })
  await window.api.cliVault.saveGlobalEnvVars({ envVars: {} })
}

async function saveProjectConfig(
  project: Project,
  updater: (cfg: ProjectConfig) => Promise<ProjectConfig>
): Promise<void> {
  const nextConfig = await updater(project.config ?? {})
  await window.api.projects.update({ projectId: project.id, updates: { config: nextConfig } })
}

export async function toggleProjectSecretRow(
  project: Project,
  pathScope: string | undefined,
  row: SecretScopeRow
): Promise<void> {
  await saveProjectConfig(project, async (cfg) => {
    const decls = [...(cfg.secretDeclarations ?? [])]
    if (row.kind === 'secret') {
      return {
        ...cfg,
        secretDeclarations: decls.map((d) =>
          d.name === row.name && (d.pathScope ?? '') === (pathScope ?? '')
            ? { ...d, agentExposure: row.sealed ? ('direct' as const) : ('sealed' as const) }
            : d
        )
      }
    }
    await window.api.projects.setSecretBinding({
      projectId: project.id,
      name: scopedSecretBindingKey(row.name, pathScope),
      kind: 'host-vault',
      literalValue: row.value
    })
    const nextDecls = [
      ...decls.filter((d) => !(d.name === row.name && (d.pathScope ?? '') === (pathScope ?? ''))),
      {
        name: row.name,
        required: false,
        agentExposure: 'sealed' as const,
        ...(pathScope ? { pathScope } : {})
      }
    ]
    if (pathScope) {
      const nextFolderVars = { ...cfg.scopedEnvVars?.[pathScope] }
      delete nextFolderVars[row.name]
      const nextScoped = { ...cfg.scopedEnvVars }
      if (Object.keys(nextFolderVars).length === 0) {
        delete nextScoped[pathScope]
      } else {
        nextScoped[pathScope] = nextFolderVars
      }
      return { ...cfg, secretDeclarations: nextDecls, scopedEnvVars: nextScoped }
    }
    const nextEnv = { ...cfg.envVars }
    delete nextEnv[row.name]
    return { ...cfg, secretDeclarations: nextDecls, envVars: nextEnv }
  })
}

export async function deleteProjectSecretRow(
  project: Project,
  pathScope: string | undefined,
  row: SecretScopeRow
): Promise<void> {
  await saveProjectConfig(project, async (cfg) => {
    if (row.kind === 'secret') {
      await window.api.projects.deleteSecretBinding({
        projectId: project.id,
        name: scopedSecretBindingKey(row.name, pathScope)
      })
      return {
        ...cfg,
        secretDeclarations: (cfg.secretDeclarations ?? []).filter(
          (d) => !(d.name === row.name && (d.pathScope ?? '') === (pathScope ?? ''))
        )
      }
    }
    if (pathScope) {
      const nextFolderVars = { ...cfg.scopedEnvVars?.[pathScope] }
      delete nextFolderVars[row.name]
      const nextScoped = { ...cfg.scopedEnvVars }
      if (Object.keys(nextFolderVars).length === 0) {
        delete nextScoped[pathScope]
      } else {
        nextScoped[pathScope] = nextFolderVars
      }
      return { ...cfg, scopedEnvVars: nextScoped }
    }
    const nextEnv = { ...cfg.envVars }
    delete nextEnv[row.name]
    return { ...cfg, envVars: nextEnv }
  })
}

export async function applyProjectBulkAction(
  project: Project,
  pathScope: string | undefined,
  action: SecretsBulkAction,
  selected: readonly SecretScopeRow[]
): Promise<void> {
  const secretNames = new Set(selected.filter((r) => r.kind === 'secret').map((r) => r.name))
  const envSelected = selected.filter(
    (r): r is Extract<SecretScopeRow, { kind: 'env' }> => r.kind === 'env'
  )
  await saveProjectConfig(project, async (cfg) => {
    let decls = [...(cfg.secretDeclarations ?? [])]
    const envVars = { ...cfg.envVars }
    const scopedEnvVars = { ...cfg.scopedEnvVars }
    const folderVars = pathScope ? { ...scopedEnvVars[pathScope] } : null

    if (action === 'delete') {
      for (const name of secretNames) {
        await window.api.projects.deleteSecretBinding({
          projectId: project.id,
          name: scopedSecretBindingKey(name, pathScope)
        })
      }
      decls = decls.filter(
        (d) => !(secretNames.has(d.name) && (d.pathScope ?? '') === (pathScope ?? ''))
      )
      for (const r of envSelected) {
        if (folderVars) {
          delete folderVars[r.name]
        } else {
          delete envVars[r.name]
        }
      }
    } else if (action === 'shield') {
      decls = decls.map((d) =>
        secretNames.has(d.name) && (d.pathScope ?? '') === (pathScope ?? '')
          ? { ...d, agentExposure: 'sealed' as const }
          : d
      )
      for (const r of envSelected) {
        await window.api.projects.setSecretBinding({
          projectId: project.id,
          name: scopedSecretBindingKey(r.name, pathScope),
          kind: 'host-vault',
          literalValue: r.value
        })
        decls = [
          ...decls.filter((d) => !(d.name === r.name && (d.pathScope ?? '') === (pathScope ?? ''))),
          {
            name: r.name,
            required: false,
            agentExposure: 'sealed' as const,
            ...(pathScope ? { pathScope } : {})
          }
        ]
        if (folderVars) {
          delete folderVars[r.name]
        } else {
          delete envVars[r.name]
        }
      }
    } else if (action === 'allow-agent') {
      decls = decls.map((d) =>
        secretNames.has(d.name) && (d.pathScope ?? '') === (pathScope ?? '')
          ? { ...d, agentExposure: 'direct' as const }
          : d
      )
    }

    if (pathScope && folderVars) {
      if (Object.keys(folderVars).length === 0) {
        delete scopedEnvVars[pathScope]
      } else {
        scopedEnvVars[pathScope] = folderVars
      }
      return { ...cfg, secretDeclarations: decls, scopedEnvVars }
    }
    return { ...cfg, secretDeclarations: decls, envVars }
  })
}

export async function deleteAllProjectScopeSecrets(
  project: Project,
  pathScope: string | undefined
): Promise<void> {
  await saveProjectConfig(project, async (cfg) => {
    const targetDecls = (cfg.secretDeclarations ?? []).filter(
      (d) => (d.pathScope ?? '') === (pathScope ?? '')
    )
    for (const d of targetDecls) {
      await window.api.projects.deleteSecretBinding({
        projectId: project.id,
        name: scopedSecretBindingKey(d.name, pathScope)
      })
    }
    const remainingDecls = (cfg.secretDeclarations ?? []).filter(
      (d) => (d.pathScope ?? '') !== (pathScope ?? '')
    )
    if (pathScope) {
      const nextScoped = { ...cfg.scopedEnvVars }
      delete nextScoped[pathScope]
      return { ...cfg, secretDeclarations: remainingDecls, scopedEnvVars: nextScoped }
    }
    return { ...cfg, secretDeclarations: remainingDecls, envVars: {} }
  })
}
