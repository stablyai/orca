// Desktop main transport adapter bridging RemoteServerLayoutManager to runtime-environments IPC/connections.

import type { LayoutApplyReply } from '#shared/workspace-layout/workspace-layout-command-types'
import type { RemoteServerLayoutTransport } from '../../workspace-layout/remote-server-layout-client'
import {
  getRuntimeEnvironmentStatusSnapshot,
  getRuntimeEnvironmentStatusSnapshots
} from '../connections/runtime-environment-request-connections'
import { isRuntimeEnvironmentManuallyDisconnected } from '../connectivity/runtime-environment-manual-disconnect'
import { getRuntimeEnvironmentTransportGeneration } from '../connections/runtime-environment-transport-generation'
import {
  callRuntimeEnvironment,
  subscribeRuntimeEnvironment
} from '../requests/runtime-environment-transport-routing'
import { onRuntimeEnvironmentStatusPublished } from '../status/runtime-environment-status-owner'

const REMOTE_LAYOUT_TIMEOUT_MS = 15_000

function isLayoutApplyReply(value: unknown): value is LayoutApplyReply {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  if (!('ok' in value) || typeof value.ok !== 'boolean') {
    return false
  }
  if (value.ok) {
    return 'result' in value && typeof value.result === 'object' && value.result !== null
  }
  return 'code' in value && typeof value.code === 'string'
}

export function createRemoteServerLayoutTransport(
  getUserDataPath: () => string
): RemoteServerLayoutTransport {
  return {
    isManuallyDisconnected: isRuntimeEnvironmentManuallyDisconnected,
    getInitialStatuses: () => getRuntimeEnvironmentStatusSnapshots(),
    getStatus: (environmentId) => getRuntimeEnvironmentStatusSnapshot(environmentId),
    onStatusChanged: (listener) => onRuntimeEnvironmentStatusPublished(listener),
    subscribeLayout: async (environmentId, callbacks, signal) => {
      const generation = getRuntimeEnvironmentTransportGeneration(environmentId)
      return subscribeRuntimeEnvironment(
        getUserDataPath(),
        environmentId,
        'layout.subscribe',
        {},
        REMOTE_LAYOUT_TIMEOUT_MS,
        {
          onEvent: (payload) => {
            if (payload.type === 'response') {
              callbacks.onResponse(payload.response)
            } else if (payload.type === 'error') {
              callbacks.onError({ code: payload.code, message: payload.message })
            }
          },
          onClose: callbacks.onClose
        },
        () =>
          !signal.aborted && getRuntimeEnvironmentTransportGeneration(environmentId) === generation,
        signal
      )
    },
    applyLayout: async (environmentId, command, options) => {
      try {
        const response = await callRuntimeEnvironment(
          getUserDataPath(),
          environmentId,
          'layout.apply',
          options?.durable ? { command, durable: true } : { command },
          REMOTE_LAYOUT_TIMEOUT_MS
        )
        if (!response.ok) {
          return null
        }
        return isLayoutApplyReply(response.result) ? response.result : null
      } catch {
        return null
      }
    }
  }
}
