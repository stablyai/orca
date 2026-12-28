import {
  backendUsageTransport,
  documentIpcEnabled,
  invokeDirect,
  onStream,
  sendStream,
  unsubscribeStream
} from '../usage/backend-port-client'
import {
  closeRuntimeEnvironmentSubscriptions,
  type RuntimeEnvironmentSubscriptionEvent,
  type RuntimeEnvironmentSubscriptionIpc
} from './runtime-environment-subscriptions'
import { ipcRenderer } from 'electron'

let detach: (() => void) | undefined
const direct: RuntimeEnvironmentSubscriptionIpc = {
  documentBound: true,
  invoke(channel, args) {
    return channel === 'runtimeEnvironments:unsubscribe'
      ? unsubscribeStream({ t: 'server', c: channel, p: args })
      : invokeDirect(channel, args)
  },
  send(channel, args) {
    if (!sendStream({ t: 'server', c: channel, p: args })) {
      throw new Error('Server stream disconnected.')
    }
  },
  on(channel, listener) {
    detach = onStream(channel, (event) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the saved server endpoint sends events on this port channel.
      listener(undefined, event as RuntimeEnvironmentSubscriptionEvent)
    )
  },
  removeListener() {
    detach?.()
    detach = undefined
  }
}

if (documentIpcEnabled) {
  backendUsageTransport.onConnectionChanged((connected, state) => {
    if (!connected && !state?.initial) {
      closeRuntimeEnvironmentSubscriptions(direct)
    }
  })
}

export const serverSubscriptionIpc = documentIpcEnabled ? direct : ipcRenderer
