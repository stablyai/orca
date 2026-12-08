import type { GlobalSecretsSnapshot } from '../../../../../preload/api/cli-vault/cli-vault-api'
import type { SecretsBulkAction, SecretScopeRow } from './SecretsScopeGroupCard'

const scopeQueues = new Map<string, Promise<void>>()

export function runSerializedScope<T>(scopeKey: string, task: () => Promise<T>): Promise<T> {
  const previous = scopeQueues.get(scopeKey) ?? Promise.resolve()
  const next = previous.then(task, task)
  const settled = next.then(
    () => undefined,
    () => undefined
  )
  scopeQueues.set(scopeKey, settled)
  void settled.finally(() => {
    if (scopeQueues.get(scopeKey) === settled) {
      scopeQueues.delete(scopeKey)
    }
  })
  return next
}

function runSerializedGlobal<T>(task: (snapshot: GlobalSecretsSnapshot) => Promise<T>): Promise<T> {
  return runSerializedScope('global', async () => {
    const fresh = await window.api.cliVault.getGlobalSecrets()
    return task(fresh)
  })
}

export async function toggleGlobalSecretRow(row: SecretScopeRow): Promise<void> {
  await runSerializedGlobal(async (snapshot) => {
    if (row.kind === 'secret') {
      const targetExposure = row.sealed ? ('direct' as const) : ('sealed' as const)
      const next = snapshot.secretDeclarations.map((d) =>
        d.name === row.name ? { ...d, agentExposure: targetExposure } : d
      )
      await window.api.cliVault.saveGlobalSecretDeclarations({ declarations: next })
      return
    }
    const value = snapshot.envVars[row.name] ?? row.value
    const hadBinding = snapshot.bindings.some((b) => b.name === row.name)
    await window.api.cliVault.setGlobalSecretBinding({ name: row.name, literalValue: value })
    const existingDecl = snapshot.secretDeclarations.find((d) => d.name === row.name)
    const sealedDecl = {
      ...(existingDecl ?? { name: row.name, required: false }),
      agentExposure: 'sealed' as const
    }
    const nextDecls = [
      ...snapshot.secretDeclarations.filter((d) => d.name !== row.name),
      sealedDecl
    ]
    try {
      await window.api.cliVault.saveGlobalSecretDeclarations({ declarations: nextDecls })
    } catch (error) {
      if (!hadBinding) {
        await window.api.cliVault.deleteGlobalSecretBinding({ name: row.name }).catch(() => {})
      }
      throw error
    }
    const nextEnv = { ...snapshot.envVars }
    delete nextEnv[row.name]
    await window.api.cliVault.saveGlobalEnvVars({ envVars: nextEnv })
  })
}

export async function deleteGlobalSecretRow(row: SecretScopeRow): Promise<void> {
  await runSerializedGlobal(async (snapshot) => {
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
  })
}

export async function applyGlobalBulkAction(
  action: SecretsBulkAction,
  selected: readonly SecretScopeRow[]
): Promise<void> {
  const secretNames = new Set(selected.filter((r) => r.kind === 'secret').map((r) => r.name))
  const envSelected = selected.filter(
    (r): r is Extract<SecretScopeRow, { kind: 'env' }> => r.kind === 'env'
  )
  await runSerializedGlobal(async (snapshot) => {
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
      for (const r of envSelected) {
        const value = snapshot.envVars[r.name] ?? r.value
        await window.api.cliVault.setGlobalSecretBinding({ name: r.name, literalValue: value })
        declMap.set(r.name, { name: r.name, required: false, agentExposure: 'sealed' })
      }
      await window.api.cliVault.saveGlobalSecretDeclarations({
        declarations: [...declMap.values()]
      })
      if (envSelected.length > 0) {
        const nextEnv = { ...snapshot.envVars }
        for (const r of envSelected) {
          delete nextEnv[r.name]
        }
        await window.api.cliVault.saveGlobalEnvVars({ envVars: nextEnv })
      }
      return
    }
    if (action === 'allow-agent' && secretNames.size > 0) {
      const nextDecls = snapshot.secretDeclarations.map((d) =>
        secretNames.has(d.name) ? { ...d, agentExposure: 'direct' as const } : d
      )
      await window.api.cliVault.saveGlobalSecretDeclarations({ declarations: nextDecls })
    }
  })
}

export async function deleteAllGlobalSecrets(): Promise<void> {
  await runSerializedGlobal(async (snapshot) => {
    const names = new Set([
      ...snapshot.secretDeclarations.map((d) => d.name),
      ...snapshot.bindings.map((b) => b.name)
    ])
    for (const name of names) {
      await window.api.cliVault.deleteGlobalSecretBinding({ name })
    }
    await window.api.cliVault.saveGlobalSecretDeclarations({ declarations: [] })
    await window.api.cliVault.saveGlobalEnvVars({ envVars: {} })
  })
}
