import { randomUUID } from 'node:crypto'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { managesUpdates } from '#shared/orca-profiles/orca-cloud-team-policy'
import {
  agentCliUpdateSettingsForMode,
  effectiveAgentCliUpdateMode,
  isAgentCliAutoUpdateByDefault,
  resolveAgentCliUpdateMode
} from '#shared/updater/agent-cli-update-mode'
import {
  captureAgentCliPolicy,
  getActiveAgentCliPolicy,
  getActivePolicyRefreshState,
  getActiveTeamCapabilities,
  isActiveManagedAuthBlocked
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import { profileStateWriterFailureOutcome } from '../persistence/profile-state/writer/profile-state-writer-errors'
import type { Store } from '../persistence/loading-store/store'
import {
  type AgentCliConsentOwner,
  supportsAgentCliAutoUpdate
} from '../runtime/host-runtime-capabilities'

type Fence = ReturnType<typeof captureAgentCliPolicy>
const revisions = new WeakMap<
  Store,
  { owner: AgentCliConsentOwner; fence: Fence; key: string; revision: string }
>()
const generations = new WeakMap<Store, number>()
const uncertain = new WeakMap<object, string>()
const writes = new WeakMap<object, Promise<void>>()

export function consentWrite(store: object) {
  return uncertain.has(store) || writes.get(store)
}

export function allowed(fence: Fence): boolean {
  const policy = getActiveAgentCliPolicy()
  return (
    fence === captureAgentCliPolicy() &&
    supportsAgentCliAutoUpdate() &&
    getActivePolicyRefreshState() !== 'member' &&
    !isActiveManagedAuthBlocked() &&
    (policy === 'auto' ||
      (policy === 'member' && !managesUpdates(getActiveTeamCapabilities()?.teamPolicy)))
  )
}

function consentKeys(settings: GlobalSettings) {
  return JSON.stringify([
    settings.agentCliUpdateMode,
    settings.checkAgentCliUpdates,
    settings.agentCliAutoUpdateDefault
  ])
}

// A reopened writer accepts only the last acknowledged SQLite revision.
async function reconcile(store: Store) {
  const prior = uncertain.get(store)
  if (prior === undefined || writes.has(store)) {
    return
  }
  const verified = store.parts.storage.verifyPersistedRevision()
  writes.set(store, verified)
  try {
    await verified
    if (consentKeys(store.getSettings()) === prior) {
      uncertain.delete(store)
      revisions.delete(store)
    }
  } catch {
    // Retry on the next explicit read or edit, never from automatic admission.
  } finally {
    writes.delete(store)
  }
}

function requireAvailable(store: Store) {
  if (consentWrite(store)) {
    throw new Error('Agent CLI consent unavailable until durable settings are loaded')
  }
}

export async function readAgentCliConsent(owner: AgentCliConsentOwner) {
  if (uncertain.has(owner.store)) {
    await reconcile(owner.store)
  }
  if (!owner.active) {
    throw new Error('Agent CLI consent unavailable')
  }
  requireAvailable(owner.store)
  return snapshot(owner)
}

function snapshot(owner: AgentCliConsentOwner) {
  const { store } = owner
  const settings = store.getSettings()
  const fence = captureAgentCliPolicy()
  const policy = getActiveAgentCliPolicy()
  const stored = resolveAgentCliUpdateMode(settings)
  const hasMode = settings.agentCliUpdateMode !== undefined
  const explicit = hasMode && !(stored === 'auto' && settings.agentCliAutoUpdateDefault === 'on')
  const canAuto = allowed(fence)
  const key = [stored, hasMode, explicit, policy, canAuto].join(':')
  let current = revisions.get(store)
  if (!current || current.owner !== owner || current.fence !== fence || current.key !== key) {
    current = { owner, fence, key, revision: randomUUID() }
    revisions.set(store, current)
  }
  return {
    stored,
    explicit,
    policy,
    canAuto,
    effective: effectiveAgentCliUpdateMode(settings, policy),
    revision: current.revision
  }
}

class AgentCliConsentRefused extends Error {}

/** Saves the default-on card's answer only while no other choice or team policy has replaced it. */
export async function answerAgentCliAutoUpdateCard(
  store: Store,
  mode: 'auto' | 'remind'
): Promise<{ saved: boolean }> {
  try {
    const save = prepareAgentCliConsent(
      store,
      agentCliUpdateSettingsForMode(mode),
      undefined,
      isAgentCliAutoUpdateByDefault
    )
    await save()
    return { saved: true }
  } catch (error) {
    if (error instanceof AgentCliConsentRefused) {
      return { saved: false }
    }
    throw error
  }
}

export function prepareAgentCliConsent(
  store: Store,
  updates: Partial<GlobalSettings>,
  rpc?: { owner: AgentCliConsentOwner; expectedRevision: string },
  stillWanted?: (current: GlobalSettings) => boolean
) {
  const fence = captureAgentCliPolicy()
  const generation = generations.get(store) ?? 0
  const mode = resolveAgentCliUpdateMode(updates)
  const refusal = (current: GlobalSettings) => {
    if (fence !== captureAgentCliPolicy() || getActiveAgentCliPolicy() !== 'member') {
      return 'Agent CLI updates are managed by your team'
    }
    if (
      (!rpc && generation !== (generations.get(store) ?? 0)) ||
      stillWanted?.(current) === false
    ) {
      return 'Agent CLI consent changed. Refresh and try again.'
    }
    if (rpc) {
      const { owner, expectedRevision } = rpc
      if (!owner.active || owner.store !== store) {
        return 'Agent CLI consent unavailable'
      }
      const consent = snapshot(owner)
      if (consent.revision !== expectedRevision) {
        return 'Agent CLI consent changed. Refresh and try again.'
      }
      if (mode === 'auto' && !consent.canAuto) {
        return 'Agent CLI auto-update unavailable'
      }
    }
    return undefined
  }
  if (rpc) {
    requireAvailable(store)
  }
  const denied = refusal(store.getSettings())
  if (denied) {
    throw new AgentCliConsentRefused(denied)
  }
  Object.assign(updates, agentCliUpdateSettingsForMode(mode))
  return async (
    originWebContentsId?: number,
    deriveUpdates?: (current: GlobalSettings) => Partial<GlobalSettings>,
    canApply?: (current: GlobalSettings, updates: Partial<GlobalSettings>) => boolean
  ) => {
    if (uncertain.has(store)) {
      await reconcile(store)
    }
    requireAvailable(store)
    const settled = Promise.withResolvers<void>()
    writes.set(store, settled.promise)
    let refused: string | undefined
    let prior: string | undefined
    try {
      const result = await store.updateSettingsAndFlush(updates, {
        notifyListeners: true,
        originWebContentsId,
        deriveUpdates,
        canApply: (current, derived) => {
          if (canApply?.(current, derived) !== false) {
            return true
          }
          refused = 'Change agent permissions from Agent Settings.'
          prior = undefined
          return false
        },
        shouldUpdate: (current) => {
          // Throwing inside a durable mutation freezes all profile writes.
          refused = refusal(current)
          if (!refused) {
            prior = consentKeys(current)
            // Only a revision-checked Settings choice can confirm an already stored Auto.
            if (mode === 'auto' && !stillWanted && (rpc || current.agentCliUpdateMode !== 'auto')) {
              updates.agentCliAutoUpdateDefault = undefined
            }
          }
          return !refused
        }
      })
      if (refused) {
        throw new AgentCliConsentRefused(refused)
      }
      generations.set(store, generation + 1)
      revisions.delete(store)
      return result
    } catch (error) {
      if (prior !== undefined) {
        revisions.delete(store)
        if (
          profileStateWriterFailureOutcome(error) === 'indeterminate' ||
          consentKeys(store.getSettings()) !== prior
        ) {
          uncertain.set(store, prior)
        }
      }
      throw error
    } finally {
      writes.delete(store)
      settled.resolve()
    }
  }
}
