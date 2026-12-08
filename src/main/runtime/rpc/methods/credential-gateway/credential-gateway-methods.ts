import { defineMethod, type RpcContext } from '../../core'
import {
  GatewayClientCertPutParams,
  GatewayClientCsrParams,
  LegacyGatewayClientCertPutParams
} from '../../../../../shared/rpc-contract/orchestration/credential-gateway-params'
import { isAgentRpcCaller } from '../../callers/rpc-caller-identity'

/** Only a paired Orca (the coordinator that places work here) sets this host's gateway identity;
 *  never a phone, a window, or the host's own CLI. Returns that coordinator's device ID. */
function coordinatorDevice(
  ctx: Pick<RpcContext, 'caller' | 'clientKind' | 'pairedDeviceId'>
): string {
  if (
    ctx.clientKind !== 'runtime' ||
    ctx.caller?.kind !== 'paired-device' ||
    isAgentRpcCaller(ctx.caller) ||
    !ctx.pairedDeviceId
  ) {
    throw new Error('Only the coordinator paired with this host sets its gateway identity.')
  }
  return ctx.pairedDeviceId
}

/** Only the person at this host's own app: never a paired Orca, a phone, or the orca CLI (which
 *  agents run too). On a headless host the owner deletes credential-gateway-client/gateway.json. */
function hostOwner(ctx: Pick<RpcContext, 'caller' | 'clientKind'>): void {
  if (ctx.clientKind !== undefined || ctx.caller?.kind !== 'desktop') {
    throw new Error(
      'Only this host’s own app resets its credential gateway identity; on a headless host, delete credential-gateway-client/gateway.json in its user data.'
    )
  }
}

async function putCert(
  params: { certPem: string; caPem: string; gatewayUrl: string },
  ctx: RpcContext
): Promise<{ notAfter: string }> {
  const issuer = coordinatorDevice(ctx)
  const { putGatewayClientCert } =
    await import('../../../orchestration/hosts/credential-gateway/gateway-client-store')
  const stored = await putGatewayClientCert(params, issuer)
  // From now on this Orca's own git on the host goes through the credential gateway as well.
  const { applyGatewayGitToHostProcess } =
    await import('../../../orchestration/hosts/credential-gateway/gateway-host-tool-config')
  await applyGatewayGitToHostProcess()
  return stored
}

/** The calls that need no certificate, under one method prefix. */
function unsignedMethods(prefix: 'credentialGateway' | 'relayClient') {
  return [
    defineMethod({
      name: `${prefix}.csr`,
      permission: 'workspace',
      share: 'not-shared',
      params: GatewayClientCsrParams,
      handler: async (_params, ctx) => {
        coordinatorDevice(ctx)
        const { gatewayClientCsr } =
          await import('../../../orchestration/hosts/credential-gateway/gateway-client-store')
        return gatewayClientCsr()
      }
    }),
    // Rewrite rules and the npm config path for a job's terminal here; nothing secret.
    defineMethod({
      name: `${prefix}.toolConfig`,
      permission: 'workspace',
      share: 'not-shared',
      params: GatewayClientCsrParams,
      handler: async (_params, ctx) => {
        coordinatorDevice(ctx)
        const { gatewayHostToolConfig } =
          await import('../../../orchestration/hosts/credential-gateway/gateway-host-tool-config')
        return gatewayHostToolConfig()
      }
    }),
    defineMethod({
      name: `${prefix}.reset`,
      permission: 'workspace',
      share: 'not-shared',
      params: GatewayClientCsrParams,
      handler: async (_params, ctx) => {
        hostOwner(ctx)
        const { resetGatewayClient } =
          await import('../../../orchestration/hosts/credential-gateway/gateway-client-store')
        await resetGatewayClient()
        return { reset: true }
      }
    })
  ]
}

export const GATEWAY_CLIENT_METHODS = [
  ...unsignedMethods('credentialGateway'),
  defineMethod({
    name: 'credentialGateway.certPut',
    permission: 'workspace',
    share: 'not-shared',
    params: GatewayClientCertPutParams,
    handler: (params, ctx) => putCert(params, ctx)
  }),
  // The names before the rename to credential gateway, for a coordinator still on that build.
  ...unsignedMethods('relayClient'),
  defineMethod({
    name: 'relayClient.certPut',
    permission: 'workspace',
    share: 'not-shared',
    params: LegacyGatewayClientCertPutParams,
    handler: ({ relayUrl, ...rest }, ctx) => putCert({ ...rest, gatewayUrl: relayUrl }, ctx)
  })
]
