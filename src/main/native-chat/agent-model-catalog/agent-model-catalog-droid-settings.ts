import { isAbsolute, join, resolve } from 'node:path'
import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { normalizeRuntimePathForLocalPlatform } from '../../../shared/file-access/cross-platform-path'
import { readNodeFileWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentModelCatalogConfiguredChoice } from './agent-model-catalog-entry'
import { AGENT_MODEL_CATALOG_INPUT_CHECK_WAIT_MS } from './agent-model-catalog-listing-waiters'
import { confirmedDroidChoice } from './agent-project-model-config-keys'

// Queue by path first so retries on one stalled path can only occupy one slot.
const settingsReads = new PrioritySemaphore(3)
const pathReads = new Map<string, PrioritySemaphore>()

/** A stalled filesystem keeps its slot until the actual read settles. */
export function checkDroidSettings<T>(
  path: string,
  check: (signal: AbortSignal) => Promise<T>,
  fallback: T
): Promise<T> {
  const controller = new AbortController()
  const { signal } = controller
  const key = normalizeRuntimePathForLocalPlatform(resolve(path), process.platform)
  const reads = pathReads.get(key) ?? new PrioritySemaphore(1)
  pathReads.set(key, reads)
  const pending = reads.acquire(0, signal).then(async (releasePath) => {
    let release: (() => void) | undefined
    try {
      release = await settingsReads.acquire(0, signal)
      signal.throwIfAborted()
      return await check(signal)
    } finally {
      release?.()
      if (reads.pendingCount === 0) {
        pathReads.delete(key)
      }
      releasePath()
    }
  })
  return withTimeout(pending, AGENT_MODEL_CATALOG_INPUT_CHECK_WAIT_MS, fallback).finally(() =>
    controller.abort()
  )
}

export async function readDroidSettings(path: string, signal: AbortSignal): Promise<string> {
  const { buffer } = await readNodeFileWithinLimit(path, 1024 * 1024, {
    regularFileOnly: true,
    signal
  })
  signal.throwIfAborted()
  return buffer.toString('utf8')
}

export function droidAccountDefault(
  home: AgentSessionAccountHome,
  choice: AgentModelCatalogConfiguredChoice | null
): Promise<AgentModelCatalogConfiguredChoice | null | undefined> {
  if (
    !isLegacyAgentSessionAccountHome(home) ||
    home.variable !== 'FACTORY_HOME_OVERRIDE' ||
    !isAbsolute(home.path)
  ) {
    return Promise.resolve(undefined)
  }
  const path = join(home.path, '.factory', 'settings.json')
  return checkDroidSettings(
    path,
    async (signal) => {
      const text = await readDroidSettings(path, signal)
      return confirmedDroidChoice(text, choice)
    },
    undefined
  )
}
