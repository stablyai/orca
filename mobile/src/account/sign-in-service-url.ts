import { cleanCloudServiceOrigin } from '../../../src/shared/network/cloud-service-url'

/**
 * The app's own switch for signing in. Null is off, where nothing is asked, read or stored. Only a development
 * build can turn it on; opening it for everyone means naming the production service here.
 */
export const signInServiceUrl =
  typeof __DEV__ !== 'undefined' && __DEV__
    ? cleanCloudServiceOrigin(process.env.EXPO_PUBLIC_ORCA_ACCOUNT_SERVICE, true)
    : null
