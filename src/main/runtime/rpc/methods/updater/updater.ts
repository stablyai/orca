import { defineMethod } from '../../core'
import {
  checkRemoteServerUpdater,
  downloadRemoteServerUpdater,
  getRemoteServerUpdaterSnapshot,
  installRemoteServerUpdater
} from '../../../hosts/management/remote-server-updater'
import {
  UpdaterCheckParams,
  UpdaterFenceOperationParams
} from '../../../../../shared/rpc-contract/updater/updater-params'

export const UPDATER_METHODS = [
  defineMethod({
    name: 'updater.acquireFence',
    permission: 'host-admin',
    params: UpdaterFenceOperationParams,
    handler: (params, { runtime }) => runtime.acquireUpdateFence(params.operationId)
  }),
  defineMethod({
    name: 'updater.fenceStatus',
    permission: 'host-admin',
    params: null,
    handler: (_params, { runtime }) => runtime.updateAdmission.status()
  }),
  defineMethod({
    name: 'updater.releaseFence',
    permission: 'host-admin',
    params: UpdaterFenceOperationParams,
    handler: (params, { runtime }) => runtime.updateAdmission.release(params.operationId)
  }),
  defineMethod({
    name: 'updater.getStatus',
    permission: 'workspace',
    params: null,
    handler: (_params, { runtime }) => getRemoteServerUpdaterSnapshot(runtime.getRuntimeId())
  }),
  defineMethod({
    name: 'updater.check',
    permission: 'host-admin',
    params: UpdaterCheckParams,
    handler: (params, { runtime }) => checkRemoteServerUpdater(runtime.getRuntimeId(), params)
  }),
  defineMethod({
    name: 'updater.download',
    permission: 'host-admin',
    params: null,
    handler: (_params, { runtime }) => downloadRemoteServerUpdater(runtime.getRuntimeId())
  }),
  defineMethod({
    name: 'updater.install',
    permission: 'host-admin',
    params: null,
    handler: (_params, { runtime }) => installRemoteServerUpdater(runtime.getRuntimeId())
  })
]
