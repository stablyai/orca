import type { KnownRuntimeEnvironment } from '../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  REMOTE_SERVER_UPDATE_PINNED_CAPABILITY,
  type RemoteServerUpdateRestartImpact,
  type RemoteServerUpdaterSnapshot
} from '../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RemoteServerUpdateTransport } from '../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { resolveEnvironment } from '../runtime/pairing/environments'

export function pairedServerUpdateTransport(
  userDataPath: string,
  environment: KnownRuntimeEnvironment,
  targetVersion: string,
  confirmedRestart: boolean
) {
  const client = new RuntimeClient(userDataPath, 15_000, null, environment.id)
  const pairingRevision = environment.pairingRevision ?? environment.createdAt
  let runtimeId: string | null = null
  let refusal: RuntimeClientError | null = null
  const refuse = (error: RuntimeClientError): never => {
    refusal = error
    throw error
  }
  const call = async <T>(method: string, params?: unknown, timeoutMs = 15_000, pinned = false) => {
    const current = await resolveEnvironment(userDataPath, environment.id).catch((error: unknown) =>
      refuse(
        error instanceof RuntimeClientError
          ? error
          : new RuntimeClientError(
              'runtime_environment_unavailable',
              'The saved server could not be read. Check its version before retrying.'
            )
      )
    )
    if ((current.pairingRevision ?? current.createdAt) !== pairingRevision) {
      refuse(
        new RuntimeClientError(
          'runtime_environment_changed',
          'This server was re-paired during the update. Check its version before retrying.'
        )
      )
    }
    return (
      await client.call<T>(method, params, {
        timeoutMs,
        ...(pinned
          ? {
              requestSelection: {
                paramsForStatus: (value: unknown) => {
                  if (
                    !value ||
                    typeof value !== 'object' ||
                    !('runtimeId' in value) ||
                    value.runtimeId !== runtimeId
                  ) {
                    refuse(
                      new RuntimeClientError(
                        'runtime_environment_changed',
                        'The server restarted during the update. Check its version before retrying.'
                      )
                    )
                  }
                  return params
                }
              }
            }
          : {})
      })
    ).result
  }
  const transport: RemoteServerUpdateTransport = {
    getRuntimeStatus: (_id, timeoutMs) => call<RuntimeStatus>('status.get', undefined, timeoutMs),
    getUpdaterStatus: (_id, timeoutMs) =>
      call<RemoteServerUpdaterSnapshot>('updater.getStatus', undefined, timeoutMs),
    check: async (_id, options) => {
      const checked = await call<RemoteServerUpdaterSnapshot>(
        'updater.check',
        {
          ...options,
          targetTag: `v${targetVersion.replace(/^v/i, '')}`
        },
        undefined,
        true
      )
      if (checked.pinnedVersion !== targetVersion) {
        throw new RuntimeClientError(
          'remote_update_version_mismatch',
          'The server did not pin the requested version. Update it manually before retrying.'
        )
      }
      return checked
    },
    download: () =>
      call<RemoteServerUpdaterSnapshot>('updater.download', undefined, undefined, true),
    install: async (_id, options) => {
      const impact = await call<RemoteServerUpdateRestartImpact>(
        'updater.restartImpact',
        undefined,
        undefined,
        true
      )
      if (!Array.isArray(impact.chats) || !Array.isArray(impact.terminalPtyIds)) {
        throw new RuntimeClientError(
          'remote_update_impact_unavailable',
          'The server could not report what its restart would stop. Update it manually.'
        )
      }
      if (
        !confirmedRestart &&
        (impact.chats.length || impact.terminalPtyIds.length || impact.plainSshTerminals?.length)
      ) {
        refusal = new RuntimeClientError(
          'remote_server_update_deferred',
          'Update downloaded but restart deferred: it would stop chats or terminals. Re-run with --force --yes to accept ending that work.',
          {
            environmentId: environment.id,
            outcome: 'deferred',
            targetVersion,
            restartImpact: impact
          }
        )
        throw refusal
      }
      if (options?.expectedVersion !== targetVersion) {
        throw new RuntimeClientError(
          'remote_update_version_mismatch',
          'The staged update no longer matches the requested version.'
        )
      }
      return call('updater.install', options, undefined, true)
    },
    wait: async (milliseconds) => {
      if (refusal) {
        throw refusal
      }
      await new Promise((resolve) => setTimeout(resolve, milliseconds))
    },
    fencesRuntimeId: true
  }
  return {
    transport,
    pin: (status: RuntimeStatus) => {
      if (!status.capabilities?.includes(REMOTE_SERVER_UPDATE_PINNED_CAPABILITY)) {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'This paired server cannot install an exact requested version. Update Orca there manually first.'
        )
      }
      runtimeId = status.runtimeId
    },
    refusal: () => refusal
  }
}
