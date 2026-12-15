import { it, expect } from 'vitest'
import classes from '../../callers/teammate-method-classes.json'
import { MOBILE_HOST_UPDATE_RPC_METHODS } from '../../server/runtime-rpc-mobile-host-update-methods'
import { AGENT_CLI_UPDATE_METHODS } from './agent-cli-update'

it('keeps automatic updates restricted to host admins and preserves manual routes', () => {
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
  expect(
    AGENT_CLI_UPDATE_METHODS.filter(
      (m) => !m.name.includes('.auto') && !m.name.includes('.consent')
    ).map((m) => [m.name, m.permission])
  ).toEqual([
    ['agentCliUpdate.check', 'workspace'],
    ['agentCliUpdate.run', 'host-admin'],
    ['agentCliUpdate.subscribe', 'workspace']
  ])
  expect(MOBILE_HOST_UPDATE_RPC_METHODS.filter((m) => m.startsWith('agentCliUpdate.'))).toEqual([
    'agentCliUpdate.check',
    'agentCliUpdate.run'
  ])
})
