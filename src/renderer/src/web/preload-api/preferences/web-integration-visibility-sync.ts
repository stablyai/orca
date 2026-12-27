import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { StoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'
import { requireActiveEnvironmentOrNull } from '../../runtime/client/web-runtime-session'
import { zcodePlanSiteOwner } from './web-zcode-plan-site'

const visibilityKeys = ['jiraIntegrationVisible', 'linearIntegrationVisible'] as const

// An acknowledged write must invalidate older reads only for the changed provider.
const writeRevision = { jiraIntegrationVisible: 0, linearIntegrationVisible: 0 }
let nextWriteSequence = 0
let nextReadSequence = 0
const lastAppliedReadSequence = { jiraIntegrationVisible: 0, linearIntegrationVisible: 0 }

export function captureRead(environment: StoredWebRuntimeEnvironment) {
  const owner = zcodePlanSiteOwner(environment)
  const revisions = { ...writeRevision }
  const sequence = ++nextReadSequence
  return (
    reply: Partial<GlobalSettings>,
    settings: Partial<GlobalSettings>,
    settle: (patch: Partial<GlobalSettings>) => GlobalSettings
  ): GlobalSettings => {
    const acceptedKeys =
      zcodePlanSiteOwner(requireActiveEnvironmentOrNull()) === owner
        ? visibilityKeys.filter(
            (key) =>
              revisions[key] === writeRevision[key] && sequence >= lastAppliedReadSequence[key]
          )
        : []
    const patch: Partial<GlobalSettings> = {}
    for (const key of acceptedKeys) {
      // Missing visibility flags on older hosts mean visible, just as on mobile.
      patch[key] = reply[key] !== false
    }
    // Only a persisted read can supersede an older successful read.
    const settled = settle({ ...settings, ...patch })
    for (const key of acceptedKeys) {
      lastAppliedReadSequence[key] = sequence
    }
    return settled
  }
}

export function captureWrite(
  environment: StoredWebRuntimeEnvironment,
  updates: Partial<GlobalSettings>
) {
  const owner = zcodePlanSiteOwner(environment)
  const sequence = ++nextWriteSequence
  return {
    runtimeUpdates: integrationVisibilityUpdates(updates),
    acknowledge: (reply: Partial<GlobalSettings>): Partial<GlobalSettings> => {
      const accepted = acknowledgedIntegrationVisibility(updates, reply)
      if (Object.keys(accepted).length > 0) {
        if (zcodePlanSiteOwner(requireActiveEnvironmentOrNull()) !== owner) {
          throw new Error('The paired Orca server changed while the request was in progress.')
        }
        for (const key of visibilityKeys) {
          if (sequence < writeRevision[key]) {
            delete accepted[key]
          }
        }
      }
      return accepted
    },
    committed: (accepted: Partial<GlobalSettings>): void => {
      for (const key of visibilityKeys) {
        if (typeof accepted[key] === 'boolean') {
          writeRevision[key] = sequence
        }
      }
    }
  }
}

function integrationVisibilityUpdates(updates: Partial<GlobalSettings>): Partial<GlobalSettings> {
  const patch: Partial<GlobalSettings> = {}
  for (const key of visibilityKeys) {
    if (typeof updates[key] === 'boolean') {
      patch[key] = updates[key]
    }
  }
  return patch
}

// Only explicitly requested visibility changes may update browser-local preferences.
function acknowledgedIntegrationVisibility(
  updates: Partial<GlobalSettings>,
  reply: Partial<GlobalSettings>
): Partial<GlobalSettings> {
  const accepted = integrationVisibilityUpdates(updates)
  for (const key of visibilityKeys) {
    if (typeof accepted[key] === 'boolean' && reply[key] !== accepted[key]) {
      throw new Error(`Host did not acknowledge ${key}`)
    }
  }
  return accepted
}
