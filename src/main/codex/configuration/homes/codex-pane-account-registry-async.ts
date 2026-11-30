import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { _registryState } from './codex-pane-account-registry'
import type {
  CodexPaneAccountRecord,
  CodexPaneAccountRegistryFile
} from './codex-pane-account-registry-types'

let asyncWriteChain: Promise<void> = Promise.resolve()

async function readRegistryOrNullAsync(): Promise<CodexPaneAccountRegistryFile | null> {
  const cached = _registryState.getCached()
  if (cached) {
    return cached
  }
  let rawRegistry: string
  try {
    rawRegistry = await readFile(_registryState.getRegistryPath(), 'utf-8')
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      return null
    }
    const empty = _registryState.parseRegistry(null)
    _registryState.setCached(empty, true)
    return empty
  }
  const parsedRegistry = _registryState.parseRegistryJson(rawRegistry)
  const authoritative = _registryState.isAuthoritativeRegistry(parsedRegistry)
  const parsed = _registryState.parseRegistry(parsedRegistry)
  if (!authoritative) {
    parsed.legacyWslAttributionUnknown = true
  }
  _registryState.setCached(parsed, authoritative)
  return parsed
}

async function writeRegistryAsync(registry: CodexPaneAccountRegistryFile): Promise<boolean> {
  const registryPath = _registryState.getRegistryPath()
  const temporaryPath = `${registryPath}.${process.pid}.tmp`
  try {
    await mkdir(dirname(registryPath), { recursive: true })
    await writeFile(temporaryPath, `${JSON.stringify(registry)}\n`, {
      encoding: 'utf-8',
      mode: 0o600
    })
    await rename(temporaryPath, registryPath)
    _registryState.setAuthoritative(true)
    return true
  } catch (error) {
    console.warn('[codex-pane-accounts] Failed to persist pane account registry:', error)
    await rm(temporaryPath, { force: true }).catch(() => {})
    return false
  }
}

export function recordCodexPaneAccountAsync(
  ptyId: string,
  record: CodexPaneAccountRecord | null
): Promise<void> {
  asyncWriteChain = asyncWriteChain.then(async () => {
    const registry = await readRegistryOrNullAsync()
    if (!registry) {
      return
    }
    let changed = false
    if (!record) {
      if (ptyId in registry.panes) {
        delete registry.panes[ptyId]
        changed = true
      }
    } else {
      const existing = registry.panes[ptyId]
      if (
        !existing ||
        existing.selectionKey !== record.selectionKey ||
        existing.accountId !== record.accountId ||
        existing.homeRoute !== record.homeRoute
      ) {
        registry.panes[ptyId] = record
        changed = true
      }
    }
    if (!changed) {
      return
    }
    const keys = Object.keys(registry.panes)
    if (keys.length > 2000) {
      for (const staleKey of keys.slice(0, -2000)) {
        delete registry.panes[staleKey]
      }
    }
    await writeRegistryAsync(registry)
  })
  return asyncWriteChain
}

export function forgetCodexPaneAccountAsync(ptyId: string): Promise<void> {
  return recordCodexPaneAccountAsync(ptyId, null)
}

export async function getCodexPaneAccountAsync(
  ptyId: string
): Promise<CodexPaneAccountRecord | null> {
  const registry = (await readRegistryOrNullAsync()) ?? { version: 2, panes: {} }
  return registry.panes[ptyId] ?? null
}
