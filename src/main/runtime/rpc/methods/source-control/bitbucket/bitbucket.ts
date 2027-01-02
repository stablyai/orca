import { defineMethod } from '../../../core'
import { BitbucketConnectParams } from '#shared/rpc-contract/source-control/bitbucket-params'
import {
  connectBitbucket,
  disconnectBitbucket,
  getBitbucketConnectionStatus
} from '../../../../../bitbucket/credential-connection'
import { _resetPreflightCache } from '../../../../../preflight/agent-detection'
import { assertIntegrationCredentialCaller } from '../../../callers/integration-credential-caller'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

const CREDENTIAL_WRITE_REFUSAL =
  'Change Bitbucket credentials in Settings > Integrations or with the CLI on this host.'

// Why on the host: its preflight and Bitbucket client read ~/.orca/bitbucket-credential.* there.
export const BITBUCKET_METHODS = [
  defineMethod({
    name: 'bitbucket.connect',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BitbucketConnectParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['bitbucket.connect']> => {
      assertIntegrationCredentialCaller(ctx, CREDENTIAL_WRITE_REFUSAL)
      const result = await connectBitbucket(params)
      if (result.ok) {
        // Refresh cached source-control preflight so the card shows connected without a restart.
        _resetPreflightCache('integrations')
      }
      return result
    }
  }),
  defineMethod({
    name: 'bitbucket.disconnect',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_, ctx): Promise<RpcResultByMethod['bitbucket.disconnect']> => {
      assertIntegrationCredentialCaller(ctx, CREDENTIAL_WRITE_REFUSAL)
      await disconnectBitbucket()
      _resetPreflightCache('integrations')
      return { ok: true as const }
    }
  }),
  defineMethod({
    name: 'bitbucket.status',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    // Metadata only: status never decrypts the secret or returns it.
    handler: async (): Promise<RpcResultByMethod['bitbucket.status']> =>
      getBitbucketConnectionStatus()
  })
]
