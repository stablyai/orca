import { isAbsolute, join } from 'node:path'
import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { readNodeFileWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentModelCatalogConfiguredChoice } from './agent-model-catalog-entry'
import { AGENT_MODEL_CATALOG_INPUT_CHECK_WAIT_MS } from './agent-model-catalog-listing-waiters'
import { confirmedDroidChoice } from './agent-project-model-config-keys'

// A stalled project scan must not take the account reader's or the picker's permit.
const slots = {
  save: new PrioritySemaphore(1),
  picker: new PrioritySemaphore(1),
  account: new PrioritySemaphore(1)
}

/** A stalled filesystem keeps its slot until the actual read settles. */
export function checkDroidSettings<T>(
  purpose: keyof typeof slots,
  check: (signal: AbortSignal) => Promise<T>,
  fallback: T
): Promise<T> {
  const controller = new AbortController()
  const { signal } = controller
  const pending = slots[purpose].acquire(0, signal).then(async (release) => {
    try {
      signal.throwIfAborted()
      return await check(signal)
    } finally {
      release()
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
  choice: AgentModelCatalogConfiguredChoice
): Promise<AgentModelCatalogConfiguredChoice | null | undefined> {
  if (
    !isLegacyAgentSessionAccountHome(home) ||
    home.variable !== 'FACTORY_HOME_OVERRIDE' ||
    !isAbsolute(home.path)
  ) {
    return Promise.resolve(undefined)
  }
  return checkDroidSettings(
    'account',
    async (signal) => {
      const text = await readDroidSettings(join(home.path, '.factory', 'settings.json'), signal)
      return confirmedDroidChoice(text, choice)
    },
    undefined
  )
}
