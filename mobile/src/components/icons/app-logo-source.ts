import type { ImageSourcePropType } from 'react-native'
import { composioLogoUrl } from '../../../../src/shared/composio/composio-apps'

/** Both the bot picker and the server picker need the bundled mark when Composio has none. */
export function appLogoSource(slug: string): ImageSourcePropType {
  return slug === 'atomicmail'
    ? require('../../../../src/shared/connector-brands/atomicmail.png')
    : { uri: composioLogoUrl(slug) }
}
