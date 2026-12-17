import { withTimeoutResult } from '../../shared/concurrency/promise-timeout-fallback'
import { omittedTriggers } from './connector-hello'
import { readActiveProfileCloud } from '../orca-profiles/profile-index-store'
import { displayText } from './connector-places'
import { accountDisplayName } from './connector-token-mint'
import type { ConnectorCloudOptions } from './connector-cloud-options'

// An advisory warning must not hold up the saved ID the CLI needs to link an item.
const PREVIEW_PROFILE_TIMEOUT_MS = 250

export async function previewTriggerOmissions(
  options: ConnectorCloudOptions,
  features: ReadonlySet<string> | null
) {
  // Keep the inventory paired with the RPC rows while the server reads its account.
  const { machine } = options
  const triggers = machine.triggers()
  const hostName = machine.hostName()
  const hostKey = machine.shareSend?.hostKey() ?? null
  const previewBots = machine.previewBots?.()
  const bots = previewBots ? undefined : machine.bots()
  const profile = await withTimeoutResult(
    readActiveProfileCloud(options.userDataPath),
    PREVIEW_PROFILE_TIMEOUT_MS
  )
  if (!profile.ok) {
    return []
  }
  const cloud = profile.value
  return omittedTriggers(
    {
      ...machine,
      shareSend: machine.shareSend && { ...machine.shareSend, hostKey: () => hostKey },
      hostName: () => hostName,
      ownerName: () => displayText(accountDisplayName(cloud)),
      triggers: () => triggers,
      bots: () => previewBots?.(cloud?.userId ?? null) ?? bots ?? []
    },
    features
  )
}
