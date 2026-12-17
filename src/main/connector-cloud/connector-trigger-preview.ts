import { omittedTriggers } from './connector-hello'
import { readActiveProfileCloud } from '../orca-profiles/profile-index-store'
import { displayText } from './connector-places'
import { accountDisplayName } from './connector-token-mint'
import type { ConnectorCloudOptions } from './connector-cloud-options'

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
  const cloud = await readActiveProfileCloud(options.userDataPath)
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
