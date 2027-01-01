import {
  HeavyCommandControlParams,
  HeavyCommandPolicyParams
} from '../../../../../shared/rpc-contract/host-heavy-command-params'
import { prepareHeavyCommandHost } from '../../../../host-workloads/heavy-command-host'
import { defineMethod } from '../../core'

export const HEAVY_COMMAND_METHODS = [
  defineMethod({
    name: 'heavyCommands.status',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async () => (await prepareHeavyCommandHost()).status()
  }),
  defineMethod({
    name: 'heavyCommands.configure',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: HeavyCommandPolicyParams,
    handler: async (params) => (await prepareHeavyCommandHost()).configure(params)
  }),
  defineMethod({
    name: 'heavyCommands.control',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: HeavyCommandControlParams,
    handler: async (params) => (await prepareHeavyCommandHost()).control(params.id, params.action)
  })
]
