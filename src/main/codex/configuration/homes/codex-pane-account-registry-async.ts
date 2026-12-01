import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { durableWriteTempPath } from '../../../filesystem/durable-file-write'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import { _registryState } from './codex-pane-account-registry'
import type {
  CodexPaneAccountRecord,
  CodexPaneAccountRegistryFile
} from './codex-pane-account-registry-types'

const MAX_TRACKED_PANES = 2000
const RETRY_DELAYS_MS = [100, 1_000, 5_000, 30_000] as const

let asyncWriteChain: Promise<void> = Promise.resolve()
const pendingMutations = new Map<string, CodexPaneAccountRecord | null>()
let needsPersistence = false
let retryTimer: ReturnType<typeof setTimeout> | null = null
let retryAttempt = 0

function clearRetryState(): void {
  if (retryTimer) {
    clearTimeout(retryTimer)
    retryTimer = null
  }
  retryAttempt = 0
}

function scheduleRetry(): void {
  if (retryTimer || retryAttempt >= RETRY_DELAYS_MS.length) {
    return
  }
  retryTimer = setTimeout(() => {
    retryTimer = null
    void flushPendingMutationsAsync()
  }, RETRY_DELAYS_MS[retryAttempt])
  retryAttempt += 1
  retryTimer.unref?.()
}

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
  const temporaryPath = durableWriteTempPath(registryPath)
  try {
    await mkdir(dirname(registryPath), { recursive: true })
    await writeFile(temporaryPath, `${JSON.stringify(registry)}\n`, {
      encoding: 'utf-8',
      mode: 0o600
    })
    await renameFileWithWindowsRetryAsync(temporaryPath, registryPath)
    _registryState.setAuthoritative(true)
    return true
  } catch (error) {
    console.warn('[codex-pane-accounts] Failed to persist pane account registry:', error)
    await rm(temporaryPath, { force: true }).catch(() => {})
    return false
  }
}

function applyMutation(
  registry: CodexPaneAccountRegistryFile,
  ptyId: string,
  record: CodexPaneAccountRecord | null
): boolean {
  if (!record) {
    if (!(ptyId in registry.panes)) {
      return false
    }
    delete registry.panes[ptyId]
    return true
  }
  const existing = registry.panes[ptyId]
  if (
    existing?.selectionKey === record.selectionKey &&
    existing.accountId === record.accountId &&
    existing.homeRoute === record.homeRoute
  ) {
    return false
  }
  registry.panes[ptyId] = record
  return true
}

function flushPendingMutationsAsync(): Promise<void> {
  asyncWriteChain = asyncWriteChain.then(async () => {
    if (pendingMutations.size === 0 && !needsPersistence) {
      clearRetryState()
      return
    }
    const registry = await readRegistryOrNullAsync()
    if (!registry) {
      scheduleRetry()
      return
    }
    let changed = false
    for (const [ptyId, record] of pendingMutations) {
      changed = applyMutation(registry, ptyId, record) || changed
    }
    const keys = Object.keys(registry.panes)
    if (keys.length > MAX_TRACKED_PANES) {
      for (const staleKey of keys.slice(0, -MAX_TRACKED_PANES)) {
        delete registry.panes[staleKey]
      }
    }
    if ((changed || needsPersistence) && !(await writeRegistryAsync(registry))) {
      needsPersistence = true
      scheduleRetry()
      return
    }
    needsPersistence = false
    pendingMutations.clear()
    clearRetryState()
  })
  return asyncWriteChain
}

export function recordCodexPaneAccountAsync(
  ptyId: string,
  record: CodexPaneAccountRecord | null
): Promise<void> {
  pendingMutations.delete(ptyId)
  pendingMutations.set(ptyId, record)
  if (pendingMutations.size > MAX_TRACKED_PANES) {
    const oldestPtyId = pendingMutations.keys().next().value
    if (typeof oldestPtyId === 'string') {
      pendingMutations.delete(oldestPtyId)
      console.warn('[codex-pane-accounts] Dropped oldest pending registry mutation at capacity')
    }
  }
  return flushPendingMutationsAsync()
}

export function forgetCodexPaneAccountAsync(ptyId: string): Promise<void> {
  return recordCodexPaneAccountAsync(ptyId, null)
}

export async function getCodexPaneAccountAsync(
  ptyId: string
): Promise<CodexPaneAccountRecord | null> {
  await asyncWriteChain
  if (pendingMutations.has(ptyId)) {
    return pendingMutations.get(ptyId) ?? null
  }
  const registry = (await readRegistryOrNullAsync()) ?? { version: 2, panes: {} }
  return registry.panes[ptyId] ?? null
}
