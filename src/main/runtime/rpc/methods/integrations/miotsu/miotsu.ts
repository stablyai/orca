import { defineMethod } from '../../../core'
import { getMiotsuConnectionService } from '../../../../../miotsu/credentials/miotsu-service'
import {
  MiotsuConnect,
  MiotsuSelection,
  MiotsuStatus
} from '../../../../../../shared/rpc-contract/miotsu/miotsu-params'

/** Miotsu's credential surface for the CLI, agents, mobile and remote hosts. */
export const MIOTSU_METHODS = [
  defineMethod({
    name: 'miotsu.connect',
    permission: 'accounts-admin',
    params: MiotsuConnect,
    handler: async (params) =>
      getMiotsuConnectionService().connect({
        baseUrl: params.baseUrl.trim(),
        token: params.token,
        ...(params.account === undefined ? {} : { account: params.account }),
        ...(params.expiresAt === undefined ? {} : { expiresAt: params.expiresAt }),
        ...(params.allowLoopbackHttp === undefined
          ? {}
          : { allowLoopbackHttp: params.allowLoopbackHttp }),
        ...(params.confirmApiOrigin === undefined
          ? {}
          : { confirmApiOrigin: params.confirmApiOrigin }),
        ...(params.confirmAuthentication === undefined
          ? {}
          : { confirmAuthentication: params.confirmAuthentication })
      })
  }),
  defineMethod({
    name: 'miotsu.status',
    permission: 'workspace',
    params: MiotsuStatus,
    handler: async (params) =>
      getMiotsuConnectionService().status(
        params?.account === undefined ? {} : { account: params.account }
      )
  }),
  defineMethod({
    name: 'miotsu.disconnect',
    permission: 'accounts-admin',
    params: MiotsuSelection,
    handler: async (params) =>
      getMiotsuConnectionService().disconnect({
        ...(params?.installationId === undefined ? {} : { installationId: params.installationId }),
        ...(params?.apiOrigin === undefined ? {} : { apiOrigin: params.apiOrigin }),
        ...(params?.account === undefined ? {} : { account: params.account })
      })
  }),
  defineMethod({
    name: 'miotsu.verify',
    permission: 'workspace',
    params: MiotsuSelection,
    handler: async (params) =>
      getMiotsuConnectionService().verify({
        ...(params?.installationId === undefined ? {} : { installationId: params.installationId }),
        ...(params?.apiOrigin === undefined ? {} : { apiOrigin: params.apiOrigin }),
        ...(params?.account === undefined ? {} : { account: params.account })
      })
  })
]
