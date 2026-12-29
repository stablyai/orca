import type { BigIntStats } from 'node:fs'
import { stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { normalizeRuntimePathForLocalPlatform } from '#shared/file-access/cross-platform-path'
import { readNodeFileWithinLimit } from '#shared/file-content/node-bounded-file-reader'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentModelCatalogConfiguredChoice } from './agent-model-catalog-entry'
import { AGENT_MODEL_CATALOG_INPUT_CHECK_WAIT_MS } from './agent-model-catalog-listing-waiters'
import { confirmedDroidChoice } from './agent-project-model-config-keys'

const settingsReads = new PrioritySemaphore(3)
const pathReads = new Map<string, PrioritySemaphore>()

export function checkDroidSettings<T>(
  check: (signal: AbortSignal) => Promise<T>,
  fallback: T
): Promise<T> {
  const controller = new AbortController()
  return withTimeout(
    check(controller.signal),
    AGENT_MODEL_CATALOG_INPUT_CHECK_WAIT_MS,
    fallback
  ).finally(() => controller.abort())
}

/** Sibling workspaces can reach the same stalled file. Hold its permit until the I/O settles. */
async function withDroidPath<T>(
  path: string,
  signal: AbortSignal,
  operation: () => Promise<T>
): Promise<T> {
  signal.throwIfAborted()
  const key = normalizeRuntimePathForLocalPlatform(resolve(path), process.platform)
  const reads = pathReads.get(key) ?? new PrioritySemaphore(1)
  pathReads.set(key, reads)
  const releasePath = await reads.acquire(0, signal)
  let release: (() => void) | undefined
  try {
    release = await settingsReads.acquire(0, signal)
    signal.throwIfAborted()
    return await operation()
  } finally {
    release?.()
    if (reads.pendingCount === 0) {
      pathReads.delete(key)
    }
    releasePath()
  }
}

export function statDroidPath(path: string, signal: AbortSignal): Promise<BigIntStats> {
  return withDroidPath(path, signal, () => stat(path, { bigint: true }))
}

export function readDroidSettings(path: string, signal: AbortSignal): Promise<string> {
  return withDroidPath(path, signal, async () => {
    const { buffer } = await readNodeFileWithinLimit(path, 256 * 1024, {
      regularFileOnly: true,
      signal
    })
    signal.throwIfAborted()
    return buffer.toString('utf8')
  })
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
  return checkDroidSettings(async (signal) => {
    const text = await readDroidSettings(path, signal)
    return confirmedDroidChoice(text, choice)
  }, undefined)
}
