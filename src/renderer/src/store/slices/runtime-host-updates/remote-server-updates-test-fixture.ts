import { vi } from 'vitest'
import {
  REMOTE_SERVER_UPDATE_CAPABILITY,
  type RemoteServerUpdateSupport
} from '../../../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeRpcSuccess } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { UpdateStatus } from '../../../../../shared/updater/update-status-types'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'

export type FakeRemoteServer = {
  id: string
  appVersion: string
  runtimeId: string
  support: RemoteServerUpdateSupport
  /** Successive `updater.getStatus` answers after a check; idle once they run out. */
  updater: UpdateStatus[]
}

export const AUTOMATIC_SUPPORT: RemoteServerUpdateSupport = {
  installMode: 'interactive',
  automatic: true,
  reason: 'available'
}

/** Stubs `window.api` so the real store refresh talks to these servers; returns the check spy. */
export function stubRemoteServerApi(
  servers: FakeRemoteServer[],
  clientVersion: string
): ReturnType<typeof vi.fn> {
  const checks = vi.fn()
  const byId = (selector: string): FakeRemoteServer => {
    const server = servers.find((candidate) => candidate.id === selector)
    if (!server) {
      throw new Error(`unknown server ${selector}`)
    }
    return server
  }
  const ok = <T>(server: FakeRemoteServer, result: T): RuntimeRpcSuccess<T> => ({
    id: 'rpc',
    ok: true,
    result,
    _meta: { runtimeId: server.runtimeId }
  })
  const snapshot = (server: FakeRemoteServer, status: UpdateStatus) => ({
    appVersion: server.appVersion,
    runtimeId: server.runtimeId,
    support: server.support,
    status
  })
  vi.stubGlobal('api', {
    runtimeEnvironments: {
      list: async () => servers.map((server) => publicRuntimeEnvironment({ id: server.id })),
      getStatus: async ({ selector }: { selector: string }) => {
        const server = byId(selector)
        const base = createCompatibleRuntimeStatusResponse(server.runtimeId).result
        return ok(server, {
          ...base,
          appVersion: server.appVersion,
          capabilities: [...(base.capabilities ?? []), REMOTE_SERVER_UPDATE_CAPABILITY],
          remoteUpdateSupport: server.support
        })
      },
      call: async ({ selector, method }: { selector: string; method: string }) => {
        const server = byId(selector)
        if (method === 'updater.check') {
          checks(selector)
          return ok(server, snapshot(server, { state: 'checking', userInitiated: true }))
        }
        return ok(server, snapshot(server, server.updater.shift() ?? { state: 'idle' }))
      }
    },
    updater: { getVersion: async () => clientVersion }
  })
  return checks
}
