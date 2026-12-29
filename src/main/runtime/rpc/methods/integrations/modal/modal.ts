import { defineMethod } from '../../../core'
import {
  ModalConnectParams,
  ModalContainersListParams
} from '#shared/rpc-contract/modal/modal-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import {
  connectModal,
  disconnectModal,
  getModalConnectionStatus,
  listConnectedModalContainers
} from '../../../../../modal/modal-connection'
import { assertIntegrationCredentialCaller } from '../../../callers/integration-credential-caller'

const CREDENTIAL_WRITE_REFUSAL =
  "An agent's CLI cannot change this server's Modal token over a pairing. On the server itself, run the Orca CLI's `modal connect`."

// Why on the host: the token in ~/.orca and the `modal` command it is handed to both live there.
// Read-only towards Modal: no method here creates, stops or changes anything in the account.
export const MODAL_METHODS = [
  defineMethod({
    name: 'modal.connect',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ModalConnectParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['modal.connect']> => {
      assertIntegrationCredentialCaller(ctx, CREDENTIAL_WRITE_REFUSAL)
      return connectModal(params)
    }
  }),
  defineMethod({
    name: 'modal.disconnect',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_, ctx): Promise<RpcResultByMethod['modal.disconnect']> => {
      assertIntegrationCredentialCaller(ctx, CREDENTIAL_WRITE_REFUSAL)
      await disconnectModal()
      return { ok: true as const }
    }
  }),
  defineMethod({
    name: 'modal.status',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    // Never returns the token secret.
    handler: async (): Promise<RpcResultByMethod['modal.status']> => getModalConnectionStatus()
  }),
  defineMethod({
    name: 'modal.containers.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ModalContainersListParams,
    handler: async (params): Promise<RpcResultByMethod['modal.containers.list']> =>
      listConnectedModalContainers({ environment: params?.environment })
  })
]
