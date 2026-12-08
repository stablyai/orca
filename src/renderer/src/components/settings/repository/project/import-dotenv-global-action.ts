import type { DotenvImportBatch } from './ImportDotenvSecretsDialog'

export async function applyGlobalDotenvImportBatch(batch: DotenvImportBatch): Promise<void> {
  const current = await window.api.cliVault.getGlobalSecrets()
  const sealedNames = new Set(batch.secrets.map((s) => s.name))
  if (batch.secrets.length > 0) {
    const preDeclMap = new Map(current.secretDeclarations.map((d) => [d.name, d]))
    let needsPreSave = false
    for (const s of batch.secrets) {
      if (s.agentExposure === 'sealed') {
        preDeclMap.set(s.name, {
          ...(preDeclMap.get(s.name) ?? { name: s.name, required: false }),
          agentExposure: 'sealed'
        })
        needsPreSave = true
      }
    }
    if (needsPreSave) {
      await window.api.cliVault.saveGlobalSecretDeclarations({
        declarations: [...preDeclMap.values()]
      })
    }
    const existingGlobalBindings = new Set(current.bindings.map((b) => b.name))
    const createdGlobalBindings: string[] = []
    const writtenGlobalNames = new Set<string>()
    try {
      for (const s of batch.secrets) {
        const saved = await window.api.cliVault.setGlobalSecretBinding({
          name: s.name,
          literalValue: s.value
        })
        if (!saved) {
          throw new Error(`Could not save global secret binding for "${s.name}".`)
        }
        writtenGlobalNames.add(s.name)
        if (!existingGlobalBindings.has(s.name)) {
          createdGlobalBindings.push(s.name)
        }
      }
      const freshAfterWrite = await window.api.cliVault.getGlobalSecrets()
      const finalDeclMap = new Map(freshAfterWrite.secretDeclarations.map((d) => [d.name, d]))
      for (const s of batch.secrets) {
        finalDeclMap.set(s.name, {
          ...(finalDeclMap.get(s.name) ?? { name: s.name, required: false }),
          agentExposure: s.agentExposure
        })
      }
      await window.api.cliVault.saveGlobalSecretDeclarations({
        declarations: [...finalDeclMap.values()]
      })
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
      const freshOnErr = await window.api.cliVault.getGlobalSecrets().catch(() => current)
      const rollbackDecls = new Map(freshOnErr.secretDeclarations.map((d) => [d.name, d]))
      const priorDecls = new Map(current.secretDeclarations.map((d) => [d.name, d]))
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
        } else if (priorDecls.has(s.name)) {
          rollbackDecls.set(s.name, priorDecls.get(s.name)!)
        } else {
          rollbackDecls.delete(s.name)
        }
      }
      await window.api.cliVault
        .saveGlobalSecretDeclarations({ declarations: [...rollbackDecls.values()] })
        .catch(() => {})
      throw error
    }
  }
  const latestGlobal = await window.api.cliVault.getGlobalSecrets()
  const hasOverlappingPlain = batch.secrets.some((s) => Object.hasOwn(latestGlobal.envVars, s.name))
  if (Object.keys(batch.envVars).length > 0 || hasOverlappingPlain) {
    const remainingEnv = Object.fromEntries(
      Object.entries(latestGlobal.envVars).filter(([name]) => !sealedNames.has(name))
    )
    await window.api.cliVault.saveGlobalEnvVars({
      envVars: { ...remainingEnv, ...batch.envVars }
    })
  }
}
