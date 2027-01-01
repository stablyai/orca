import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

const refuse = (): Promise<never> =>
  Promise.reject(new Error('an app page belongs to no computer; ask one of its computers'))

/** Stands in for the computer an app page does not have, so its bridge host needs no second code path. */
export const offlineRpcClient: RpcClient = {
  sendRequest: refuse,
  subscribe: () => () => {},
  updateTerminalSubscriptionViewport: () => {},
  getState: () => 'disconnected',
  getReconnectAttempt: () => 0,
  getLastConnectedAt: () => null,
  onStateChange: () => () => {},
  notifyForeground: () => {},
  close: () => {}
}
