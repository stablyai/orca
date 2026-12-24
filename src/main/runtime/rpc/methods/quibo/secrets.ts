import {
  QuiboDeleteSecretParams,
  QuiboGetAgentSecretSwitchParams,
  QuiboListSecretsParams,
  QuiboRunBrokeredParams,
  QuiboSetAgentSecretSwitchParams,
  QuiboSetSecretParams
} from '../../../../../shared/rpc-contract/quibo/control-room-params'
import {
  getAgentSecretSwitch,
  setAgentSecretSwitch
} from '../../../../quibo-control-room/credential-broker/broker-turn-on'
import { runBrokerCall } from '../../../../quibo-control-room/credential-broker/credential-broker'
import {
  deleteQuiboSecret,
  listQuiboSecrets,
  setQuiboSecret,
  withdrawForgottenOrganisations
} from '../../../../quibo-control-room/organisation-secrets/organisation-secrets-service'
import { isPersonRpcCaller } from '../../callers/rpc-caller-identity'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../core'

/** An agent's CLI must not learn which secrets exist, nor replace one. */
function peopleOnly(context: RpcContext): void {
  if (!isPersonRpcCaller(context)) {
    throw new InvalidArgumentError('Only a person using Quibo can see or change these secrets.')
  }
}

export const QUIBO_SECRET_METHODS = [
  defineMethod({
    name: 'quibo.listSecrets',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboListSecretsParams,
    handler: async (params, context) => {
      peopleOnly(context)
      return listQuiboSecrets(params, context.runtime)
    }
  }),
  defineMethod({
    name: 'quibo.setSecret',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboSetSecretParams,
    handler: async (params, context) => {
      peopleOnly(context)
      return setQuiboSecret(params, context.runtime)
    }
  }),
  defineMethod({
    name: 'quibo.deleteSecret',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboDeleteSecretParams,
    handler: async (params, context) => {
      peopleOnly(context)
      return deleteQuiboSecret(params, context.runtime)
    }
  }),
  defineMethod({
    name: 'quibo.getAgentSecretSwitch',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboGetAgentSecretSwitchParams,
    handler: async ({ orgName }) => getAgentSecretSwitch(orgName)
  }),
  defineMethod({
    name: 'quibo.setAgentSecretSwitch',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboSetAgentSecretSwitchParams,
    handler: async ({ orgName, enabled }, context) => {
      peopleOnly(context)
      return setAgentSecretSwitch(orgName, enabled, context.runtime)
    }
  }),
  defineMethod({
    name: 'quibo.runBrokered',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboRunBrokeredParams,
    handler: async ({ id }, context) => runBrokerCall(id, context.runtime)
  }),
  defineMethod({
    name: 'quibo.withdrawForgottenSecrets',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, context) => {
      peopleOnly(context)
      return withdrawForgottenOrganisations(context.runtime)
    }
  })
]
