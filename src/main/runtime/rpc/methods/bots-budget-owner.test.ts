import { expect, it } from 'vitest'
import { requireBotBudgetOwner } from './bots-budget-owner'
import { InvalidArgumentError } from '../rpc-argument-errors'
import { resolveRpcCallerIdentity } from '../callers/rpc-caller-identity'
import { callerScopeOf } from '../server/pairing/device-principal'
import { authenticateMobileE2EE } from '../mobile/e2ee/mobile-e2ee-auth-validation'
import type { DeviceEntry } from '../server/pairing/device-entry'

it('does not turn an authenticated runtime agent into a budget owner by omitting CLI capabilities', () => {
  const device: DeviceEntry & { deviceToken: string } = {
    deviceId: 'paired',
    name: 'Paired runtime',
    scope: 'runtime',
    pairedAt: 0,
    lastSeenAt: 0,
    deviceToken: 'paired-token'
  }
  const auth = authenticateMobileE2EE({
    plaintext: JSON.stringify({ type: 'e2ee_auth', deviceToken: 'paired-token' }),
    v2Session: null,
    resolveDevice: () => device
  })
  expect(auth.ok).toBe(true)
  if (!auth.ok) {
    throw new Error('pairing did not authenticate')
  }
  const caller = resolveRpcCallerIdentity({ pairedDeviceId: auth.device.deviceId })
  expect(caller).toEqual({ kind: 'paired-device', deviceId: 'paired' })
  expect(() => requireBotBudgetOwner({ caller, callerScope: callerScopeOf(auth.device) })).toThrow(
    InvalidArgumentError
  )
  const phone: DeviceEntry = {
    ...device,
    deviceId: 'phone',
    scope: 'mobile',
    parentDeviceId: device.deviceId
  }
  expect(() =>
    requireBotBudgetOwner({
      caller: { kind: 'paired-device', deviceId: 'phone' },
      callerScope: callerScopeOf(phone, false, device)
    })
  ).toThrow(InvalidArgumentError)
  const owner: DeviceEntry = { ...device, grants: ['desktop-control'] }
  expect(() => requireBotBudgetOwner({ caller, callerScope: callerScopeOf(owner) })).not.toThrow()
  expect(() =>
    requireBotBudgetOwner({
      caller: { kind: 'paired-device', deviceId: 'phone' },
      callerScope: callerScopeOf(phone, false, owner)
    })
  ).not.toThrow()
})

it('only a proven owner window or paired person can change a bot budget', () => {
  expect(() => requireBotBudgetOwner({ caller: { kind: 'desktop' } })).not.toThrow()
  expect(() =>
    requireBotBudgetOwner({
      caller: { kind: 'paired-device', deviceId: 'owner-phone' },
      callerScope: { kind: 'mobile' }
    })
  ).not.toThrow()
  expect(() => requireBotBudgetOwner({})).toThrow(InvalidArgumentError)
  expect(() => requireBotBudgetOwner({ caller: { kind: 'local-cli' } })).toThrow(
    InvalidArgumentError
  )
  expect(() =>
    requireBotBudgetOwner({ caller: { kind: 'paired-device', deviceId: 'agent', agent: true } })
  ).toThrow(InvalidArgumentError)
  expect(() =>
    requireBotBudgetOwner({
      caller: { kind: 'desktop' },
      plugin: { key: 'plugin', name: 'Plugin' }
    })
  ).toThrow(InvalidArgumentError)
  expect(() =>
    requireBotBudgetOwner({
      caller: { kind: 'paired-device', deviceId: 'teammate' },
      callerScope: { kind: 'bot-share', botId: 'bot', accountId: 'teammate' }
    })
  ).toThrow(InvalidArgumentError)
})
