// Alias the native-only network module to an unknown network for Vitest: nothing is remembered per network.
export const NetworkStateType = {
  NONE: 'NONE',
  UNKNOWN: 'UNKNOWN',
  CELLULAR: 'CELLULAR',
  WIFI: 'WIFI'
} as const

export const getNetworkStateAsync = async () => ({ type: NetworkStateType.NONE })
export const getIpAddressAsync = async () => '0.0.0.0'
export const addNetworkStateListener = () => ({ remove: () => {} })
