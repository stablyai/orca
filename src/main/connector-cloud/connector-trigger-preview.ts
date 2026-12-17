import { omittedTriggers } from './connector-hello'
import { readActiveProfileCloud } from '../orca-profiles/profile-index-store'
import { displayText } from './connector-places'
import { accountDisplayName } from './connector-token-mint'
import type { ConnectorCloudOptions } from './connector-cloud-options'

export async function previewTriggerOmissions(
  options: ConnectorCloudOptions,
  features: ReadonlySet<string> | null
) {
  const cloud = await readActiveProfileCloud(options.userDataPath)
  return omittedTriggers(
    cloud?.userId ?? null,
    displayText(accountDisplayName(cloud)),
    options.machine,
    features
  )
}
