import { it, expect } from 'vitest'
import classes from '../../callers/teammate-method-classes.json'
import { MOBILE_HOST_UPDATE_RPC_METHODS } from '../../server/runtime-rpc-mobile-host-update-methods'
import { AGENT_CLI_UPDATE_METHODS } from './agent-cli-update'

it('keeps automatic updates and consent restricted to host admins', () => {
  for (const action of [
    'autoPlan',
    'autoRun',
    'autoResult',
    'autoReceipts',
    'consentGet',
    'consentSet'
  ]) {
    const name = `agentCliUpdate.${action}`
    expect(AGENT_CLI_UPDATE_METHODS.find((m) => m.name === name)).toMatchObject({
      permission: 'host-admin',
      share: 'not-shared'
    })
    expect(classes.refused).toContain(name)
    expect(MOBILE_HOST_UPDATE_RPC_METHODS).not.toContain(name)
  }
})
