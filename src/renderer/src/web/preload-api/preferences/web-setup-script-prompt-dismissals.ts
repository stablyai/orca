import { runKeyedSerializedOperation } from '../../../../../shared/concurrency/keyed-serialized-operations'
import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import type { PairedUiState } from '../../../../../shared/remote-runtime/pairing/pairing-local-ui-fields'
import { readJson, writeJson } from '../web-storage'
import {
  SETUP_SCRIPT_PROMPT_DISMISSAL_PREFIX,
  withSetupScriptPromptDismissals
} from '../../../../../shared/workspace-setup/setup-script-prompt-dismissals'
import { callEnvironmentEnvelope } from '../../runtime/client/web-runtime-calls'
import {
  assertActiveEnvironment,
  isActivePairing,
  requireActiveEnvironmentOrNull
} from '../../runtime/client/web-runtime-session'

const localLock = 'orca:web-ui:setup-dismissals'
const pendingSaves = new Map<string, Promise<void>>()

async function withDismissalLock<T>(name: string, save: () => Promise<T>): Promise<T> {
  let started = false
  try {
    if (navigator.locks) {
      return await navigator.locks.request(name, () => {
        started = true
        return save()
      })
    }
  } catch (error) {
    // A denied Web Lock can fall back to this tab's queue. Never retry the write itself.
    if (started) {
      throw error
    }
  }
  return runKeyedSerializedOperation(pendingSaves, name, save)
}

// Older hosts replace the whole list. Read the same pairing just before each write.
async function saveOnOlderHost(
  id: string,
  revision: number,
  keys: readonly string[]
): Promise<boolean> {
  return withDismissalLock(`orca:setup-dismissals:${id}`, async () => {
    assertActiveEnvironment(id)
    const snapshot = await callEnvironmentEnvelope<{ ui: PersistedUIState }>(
      id,
      'ui.get',
      undefined,
      15_000,
      revision
    )
    if (!snapshot.ok) {
      return false
    }
    const saved = snapshot.result.ui.setupScriptPromptDismissedRepoIds
    if (
      saved !== undefined &&
      (!Array.isArray(saved) || !saved.every((key) => typeof key === 'string'))
    ) {
      return false
    }
    const next = withSetupScriptPromptDismissals(saved, keys)
    if (next === saved) {
      return true
    }
    assertActiveEnvironment(id)
    const written = await callEnvironmentEnvelope(
      id,
      'ui.set',
      { setupScriptPromptDismissedRepoIds: next },
      15_000,
      revision
    )
    return written.ok
  })
}

const inMemory = new Map<string, string[]>()
const reading = new Set<(key: string, keys: string[]) => void>()

function validKeys(value: unknown): string[] {
  return Array.isArray(value) &&
    value.every(
      (item) => typeof item === 'string' && item.startsWith(SETUP_SCRIPT_PROMPT_DISMISSAL_PREFIX)
    )
    ? value
    : []
}

function pending(key: string): string[] {
  return inMemory.get(key) ?? validKeys(readJson<{ keys?: string[] }>(key, {}).keys)
}

function remember(key: string, keys: string[]): void {
  try {
    if (keys.length) {
      writeJson(key, { keys })
    } else {
      window.localStorage.removeItem(key)
    }
    inMemory.delete(key)
  } catch {
    // The preference itself fit, but the browser may be out of room for the retry queue.
    inMemory.set(key, keys)
  }
  for (const observe of reading) {
    observe(key, keys)
  }
}

function dismissalTarget() {
  const env = requireActiveEnvironmentOrNull()
  if (!env) {
    return null
  }
  const revision = env.pairingRevision ?? env.createdAt
  const storageKey = `orca.web.pendingSetupDismissals.v1:${env.id}:${revision}`
  return { env, revision, storageKey }
}

type Target = NonNullable<ReturnType<typeof dismissalTarget>>

async function sendDismissals(
  { env, revision, storageKey }: Target,
  keys: string[],
  explicit: boolean
): Promise<void> {
  try {
    if (!isActivePairing(env)) {
      return
    }
    const result = await callEnvironmentEnvelope<{ ok: true }>(
      env.id,
      'ui.addSetupScriptPromptDismissals',
      { keys },
      15_000,
      revision
    )
    // Hydration must never initiate a whole-list replacement on an older host.
    const accepted = result.ok
      ? result.result.ok === true
      : explicit &&
        result.error.code === 'method_not_found' &&
        (await saveOnOlderHost(env.id, revision, keys))
    if (accepted) {
      await withDismissalLock(localLock, async () => {
        const latest = pending(storageKey)
        const sent = new Set(keys)
        remember(
          storageKey,
          latest.filter((key) => !sent.has(key))
        )
      })
    }
  } catch {
    // Retain unsent choices for this pairing across disconnects and browser reloads.
  }
}

function current(target: Target | null): boolean {
  return target ? isActivePairing(target.env) : requireActiveEnvironmentOrNull() === null
}

// An append may already have been acknowledged when a stale host snapshot finally arrives.
export function beginWebDismissalRead() {
  const target = dismissalTarget()
  const added = new Set(target ? pending(target.storageKey) : [])
  const observe = (key: string, keys: string[]) => {
    if (key === target?.storageKey) {
      for (const item of keys) {
        added.add(item)
      }
    }
  }
  const otherTab = (event: StorageEvent) => {
    if (event.key === target?.storageKey && event.newValue) {
      try {
        observe(event.key, validKeys(JSON.parse(event.newValue).keys))
      } catch {
        // Ignore malformed pending data from another tab.
      }
    }
  }
  if (target) {
    reading.add(observe)
    window.addEventListener('storage', otherTab)
  }
  return {
    environmentId: target?.env.id,
    current: () => current(target),
    merge(ui: PairedUiState): PairedUiState {
      if (!target) {
        return ui
      }
      const keys = pending(target.storageKey)
      if (keys.length) {
        observe(target.storageKey, keys)
        void sendDismissals(target, keys, false)
      }
      if (!added.size) {
        return ui
      }
      return {
        ...ui,
        setupScriptPromptDismissedRepoIds: withSetupScriptPromptDismissals(
          ui.setupScriptPromptDismissedRepoIds,
          [...added]
        )
      }
    },
    close() {
      reading.delete(observe)
      window.removeEventListener('storage', otherTab)
    }
  }
}

export async function addWebSetupScriptPromptDismissals(
  keys: readonly string[],
  persist: (
    update: (local: PersistedUIState) => Pick<PersistedUIState, 'setupScriptPromptDismissedRepoIds'>
  ) => void
): Promise<boolean> {
  const target = dismissalTarget()
  const saved = await withDismissalLock(localLock, async () => {
    if (!current(target)) {
      return null
    }
    const prior = target ? pending(target.storageKey) : undefined
    const additions = withSetupScriptPromptDismissals(prior, keys)
    persist((local) => ({
      setupScriptPromptDismissedRepoIds: withSetupScriptPromptDismissals(
        local.setupScriptPromptDismissedRepoIds,
        additions
      )
    }))
    if (target) {
      remember(target.storageKey, additions)
    }
    return additions
  })
  if (saved && target) {
    await sendDismissals(target, saved, true)
  }
  return saved !== null
}
