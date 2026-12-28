// The ACP Registry catalog and custom ACP agent checks, run on the host whose agents they are.

import {
  AcpRegistryAgentParams,
  CustomAcpAgentCheckParams,
  CustomAcpAgentSignInParams
} from '#shared/rpc-contract/host-management/acp-registry-params'
import {
  acpRegistryOperation,
  installAcpRegistryAgent,
  listAcpRegistryCatalog,
  removeAcpRegistryAgent
} from '../../../../acp/registry/acp-registry-agent-installs'
import {
  checkCustomAcpAgent,
  lastCustomAcpAgentHealth
} from '../../../../acp/custom/custom-acp-agent-health'
import { defineMethod } from '../../core'

export const ACP_REGISTRY_METHODS = [
  defineMethod({
    name: 'acpRegistry.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }) =>
      listAcpRegistryCatalog(runtime.parts.host.requireStore())
  }),
  defineMethod({
    name: 'acpRegistry.operation',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AcpRegistryAgentParams,
    handler: async ({ id }) => ({ operation: await acpRegistryOperation(id) })
  }),
  defineMethod({
    name: 'acpRegistry.install',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AcpRegistryAgentParams,
    handler: async ({ id }, { runtime }) =>
      installAcpRegistryAgent(id, runtime.parts.host.requireStore())
  }),
  defineMethod({
    name: 'acpRegistry.remove',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AcpRegistryAgentParams,
    handler: async ({ id }, { runtime }) => ({
      ok: true,
      operation: await removeAcpRegistryAgent(id, runtime.parts.host.requireStore())
    })
  }),
  defineMethod({
    name: 'customAcpAgent.health',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: CustomAcpAgentCheckParams,
    handler: async ({ agent }) => ({ health: lastCustomAcpAgentHealth(agent) })
  }),
  defineMethod({
    name: 'customAcpAgent.check',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: CustomAcpAgentCheckParams,
    handler: async ({ agent }, { runtime }) =>
      checkCustomAcpAgent(agent, runtime.parts.host.requireStore().getSettings())
  }),
  defineMethod({
    name: 'customAcpAgent.signIn',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: CustomAcpAgentSignInParams,
    handler: async ({ agent, methodId, checkedAt }, { runtime }) =>
      checkCustomAcpAgent(agent, runtime.parts.host.requireStore().getSettings(), {
        methodId,
        checkedAt
      })
  })
] as const
