import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { StoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'
import { requireActiveEnvironmentOrNull } from '../../runtime/client/web-runtime-session'
import { zcodePlanSiteOwner } from './web-zcode-plan-site'
import {
  acknowledgedIntegrationVisibility,
  integrationVisibilityUpdates
} from './web-preference-normalization'

// A read started before an acknowledged write must not replace the newer visibility.
let writeRevision = 0
let nextReadSequence = 0
let lastAppliedReadSequence = 0

export function captureRead(environment: StoredWebRuntimeEnvironment) {
  const owner = zcodePlanSiteOwner(environment)
  const revision = writeRevision
  const sequence = ++nextReadSequence
  return (reply: Partial<GlobalSettings>): Partial<GlobalSettings> => {
    if (
      zcodePlanSiteOwner(requireActiveEnvironmentOrNull()) !== owner ||
      revision !== writeRevision ||
      sequence < lastAppliedReadSequence
    ) {
      return {}
    }
    // A failed later read does not reach here and cannot discard an older successful read.
    lastAppliedReadSequence = sequence
    // Missing visibility flags on older hosts mean visible, just as on mobile.
    return {
      jiraIntegrationVisible: reply.jiraIntegrationVisible !== false,
      linearIntegrationVisible: reply.linearIntegrationVisible !== false
    }
  }
}

export function captureWrite(
  environment: StoredWebRuntimeEnvironment,
  updates: Partial<GlobalSettings>
) {
  const owner = zcodePlanSiteOwner(environment)
  return {
    runtimeUpdates: integrationVisibilityUpdates(updates),
    acknowledge: (reply: Partial<GlobalSettings>): Partial<GlobalSettings> => {
      const accepted = acknowledgedIntegrationVisibility(updates, reply)
      if (Object.keys(accepted).length > 0) {
        if (zcodePlanSiteOwner(requireActiveEnvironmentOrNull()) !== owner) {
          throw new Error('The paired Orca server changed while the request was in progress.')
        }
        writeRevision += 1
      }
      return accepted
    }
  }
}
