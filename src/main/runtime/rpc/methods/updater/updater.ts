import { defineMethod } from '../../core'
import {
  checkRemoteServerUpdater,
  downloadRemoteServerUpdater,
  getRemoteServerUpdaterSnapshot,
  installRemoteServerUpdater
} from '../../../hosts/management/remote-server-updater'
import {
  UpdaterCheckParams,
  UpdaterInstallParams
} from '#shared/rpc-contract/updater/updater-params'
import { readUpdateRestartImpact } from '../../../hosts/management/update-restart-impact'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

export const UPDATER_METHODS = [
  defineMethod({
    name: 'updater.getStatus',
    permission: 'workspace',
    share: 'not-shared',
    // Phones gate their Orca update sheet on updater.mobile.v1.
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: null,
    handler: (_params, { runtime }): Promise<RpcResultByMethod['updater.getStatus']> =>
      getRemoteServerUpdaterSnapshot(runtime.parts.host.getRuntimeId())
  }),
  defineMethod({
    name: 'updater.check',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: UpdaterCheckParams,
    handler: (params, { runtime }): Promise<RpcResultByMethod['updater.check']> =>
      checkRemoteServerUpdater(runtime.parts.host.getRuntimeId(), params)
  }),
  defineMethod({
    name: 'updater.download',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: null,
    handler: (_params, { runtime }): Promise<RpcResultByMethod['updater.download']> =>
      downloadRemoteServerUpdater(runtime.parts.host.getRuntimeId())
  }),
  defineMethod({
    name: 'updater.install',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: UpdaterInstallParams,
    handler: (params, { runtime }): Promise<RpcResultByMethod['updater.install']> =>
      installRemoteServerUpdater(runtime.parts.host.getRuntimeId(), params)
  }),
  // A remote client's restart confirm names exactly what the update would stop.
  defineMethod({
    name: 'updater.restartImpact',
    permission: 'workspace',
    share: 'not-shared',
    // A phone's restart waits for its confirm, which names what this says will stop.
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: null,
    handler: () => readUpdateRestartImpact()
  })
]
