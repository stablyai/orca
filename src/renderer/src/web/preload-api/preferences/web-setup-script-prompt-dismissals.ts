import { runKeyedSerializedOperation } from '../../../../../shared/concurrency/keyed-serialized-operations'
import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import { withSetupScriptPromptDismissals } from '../../../../../shared/workspace-setup/setup-script-prompt-dismissals'
import { callEnvironmentEnvelope } from '../../runtime/client/web-runtime-calls'
import {
  assertActiveEnvironment,
  isActivePairing,
  requireActiveEnvironmentOrNull
} from '../../runtime/client/web-runtime-session'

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
): Promise<void> {
  await withDismissalLock(`orca:setup-dismissals:${id}`, async () => {
    assertActiveEnvironment(id)
    const snapshot = await callEnvironmentEnvelope<{ ui: PersistedUIState }>(
      id,
      'ui.get',
      undefined,
      15_000,
      revision
    )
    if (!snapshot.ok) {
      return
    }
    const saved = snapshot.result.ui.setupScriptPromptDismissedRepoIds
    if (
      saved !== undefined &&
      (!Array.isArray(saved) || !saved.every((key) => typeof key === 'string'))
    ) {
      return
    }
    const next = withSetupScriptPromptDismissals(saved, keys)
    if (next !== saved) {
      assertActiveEnvironment(id)
      await callEnvironmentEnvelope(
        id,
        'ui.set',
        { setupScriptPromptDismissedRepoIds: next },
        15_000,
        revision
      )
    }
  })
}

export async function addWebSetupScriptPromptDismissals(
  keys: readonly string[],
  persist: (
    update: (local: PersistedUIState) => Pick<PersistedUIState, 'setupScriptPromptDismissedRepoIds'>
  ) => void
): Promise<boolean> {
  const environment = requireActiveEnvironmentOrNull()
  const saved = await withDismissalLock('orca:web-ui:setup-dismissals', async () => {
    if (environment ? !isActivePairing(environment) : requireActiveEnvironmentOrNull() !== null) {
      return false
    }
    persist((local) => ({
      setupScriptPromptDismissedRepoIds: withSetupScriptPromptDismissals(
        local.setupScriptPromptDismissedRepoIds,
        keys
      )
    }))
    return true
  })
  if (!saved || !environment) {
    return saved
  }
  try {
    const { id } = environment
    assertActiveEnvironment(id)
    const revision = environment.pairingRevision ?? environment.createdAt
    const result = await callEnvironmentEnvelope(
      id,
      'ui.addSetupScriptPromptDismissals',
      { keys },
      15_000,
      revision
    )
    if (!result.ok && result.error.code === 'method_not_found') {
      await saveOnOlderHost(id, revision, keys)
    }
  } catch {
    // Keep the browser-local dismissal when the host goes offline.
  }
  return true
}
