import { cleanCloudServiceOrigin } from '../../../src/shared/network/cloud-service-url'

const developing = typeof __DEV__ !== 'undefined' && __DEV__

/**
 * The app's own switch for signing in. Null is off, where nothing is asked, read or stored. Only a development
 * build can turn it on; opening it for everyone means naming the production service here.
 */
export const signInServiceUrl = developing
  ? cleanCloudServiceOrigin(process.env.EXPO_PUBLIC_ORCA_ACCOUNT_SERVICE, true)
  : null

/** Where a signed-in phone finds its computers; null is off, as is a null `signInServiceUrl`. */
export const computersServiceUrl =
  developing && signInServiceUrl
    ? cleanCloudServiceOrigin(process.env.EXPO_PUBLIC_ORCA_COMPUTERS_SERVICE, true)
    : null
