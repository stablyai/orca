import { expect, it } from 'vitest'
import { requireBotBudgetOwner } from './bots-budget-owner'
import { BOTS_BUDGET_PHONE_APP_CLIENT_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { InvalidArgumentError } from '../rpc-argument-errors'
import { resolveRpcCallerIdentity } from '../callers/rpc-caller-identity'
import { callerScopeOf } from '../server/pairing/device-principal'
import { authenticateMobileE2EE } from '../mobile/e2ee/mobile-e2ee-auth-validation'
import type { DeviceEntry } from '../server/pairing/device-entry'
import { findTokenDevice } from '../server/pairing/device-entry'
import { planDeviceKeyFork } from '../server/pairing/device-key-fork'

const PHONE_APP = [BOTS_BUDGET_PHONE_APP_CLIENT_CAPABILITY]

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
      clientCapabilities: PHONE_APP,
      callerScope: callerScopeOf(phone, false, (id) =>
        id === device.deviceId ? device : undefined
      )
    })
  ).toThrow(InvalidArgumentError)
  const owner: DeviceEntry = { ...device, grants: ['desktop-control'] }
  expect(() => requireBotBudgetOwner({ caller, callerScope: callerScopeOf(owner) })).not.toThrow()
  expect(() =>
    requireBotBudgetOwner({
      caller: { kind: 'paired-device', deviceId: 'phone' },
      clientCapabilities: PHONE_APP,
      callerScope: callerScopeOf(phone, false, (id) => (id === owner.deviceId ? owner : undefined))
    })
  ).not.toThrow()
  // The same pairing opened from a web page.
  expect(() =>
    requireBotBudgetOwner({
      caller: { kind: 'paired-device', deviceId: 'phone' },
      clientCapabilities: PHONE_APP,
      callerScope: callerScopeOf(
        phone,
        true,
        (id) => (id === owner.deviceId ? owner : undefined),
        true
      )
    })
  ).toThrow(InvalidArgumentError)
})

it('only a proven owner window or authorized paired principal can change a bot budget', () => {
  expect(() => requireBotBudgetOwner({ caller: { kind: 'desktop' } })).not.toThrow()
  expect(() =>
    requireBotBudgetOwner({
      caller: { kind: 'paired-device', deviceId: 'owner-phone' },
      clientCapabilities: PHONE_APP,
      callerScope: callerScopeOf({
        deviceId: 'owner-phone',
        name: 'Owner phone',
        scope: 'mobile',
        pairedAt: 0,
        lastSeenAt: 0
      })
    })
  ).not.toThrow()
  expect(() =>
    requireBotBudgetOwner({
      caller: { kind: 'paired-device', deviceId: 'unproven-phone' },
      clientCapabilities: PHONE_APP,
      callerScope: { kind: 'mobile' }
    })
  ).toThrow(InvalidArgumentError)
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

it('keeps an authenticated creator-owned phone and its real key fork within the creator authority', () => {
  const creator: DeviceEntry = {
    deviceId: 'creator',
    name: 'Runtime',
    scope: 'runtime',
    pairedAt: 1,
    lastSeenAt: 1
  }
  const phone: DeviceEntry = {
    deviceId: 'created-phone',
    name: 'Phone',
    scope: 'mobile',
    pairedAt: 1,
    lastSeenAt: 1,
    token: 'phone-token',
    createdByDeviceId: creator.deviceId
  }
  const fork = planDeviceKeyFork([creator, phone], phone.deviceId, 'A'.repeat(43), 'Phone key', 2)
  expect(fork.entry.createdByDeviceId).toBeUndefined()
  expect(fork.entry.parentDeviceId).toBeUndefined()
  expect(fork.entry.forkedFrom).toBe('created-phone')
  const lookup = (id: string) => fork.nextDevices.find((device) => device.deviceId === id)
  const authenticated = authenticateMobileE2EE({
    plaintext: JSON.stringify({ type: 'e2ee_auth', deviceToken: 'phone-token' }),
    v2Session: null,
    resolveDevice: (token) => {
      const device = findTokenDevice(fork.nextDevices, token)
      return device ? { ...device, deviceToken: token } : null
    }
  })
  if (!authenticated.ok) {
    throw new Error('the stored phone credential must authenticate')
  }
  const caller = resolveRpcCallerIdentity({ pairedDeviceId: authenticated.device.deviceId })
  expect(caller).toEqual({ kind: 'paired-device', deviceId: 'created-phone' })
  expect(() =>
    requireBotBudgetOwner({
      caller,
      clientCapabilities: PHONE_APP,
      callerScope: callerScopeOf(authenticated.device, false, lookup)
    })
  ).toThrow(InvalidArgumentError)
  const keyedCaller = resolveRpcCallerIdentity({ pairedDeviceId: fork.entry.deviceId })
  expect(() =>
    requireBotBudgetOwner({
      caller: keyedCaller,
      clientCapabilities: PHONE_APP,
      callerScope: callerScopeOf(fork.entry, false, lookup)
    })
  ).toThrow(InvalidArgumentError)
  const granted: DeviceEntry = { ...creator, grants: ['desktop-control'] }
  const approvedLookup = (id: string) => (id === creator.deviceId ? granted : lookup(id))
  expect(() =>
    requireBotBudgetOwner({
      caller: keyedCaller,
      clientCapabilities: PHONE_APP,
      callerScope: callerScopeOf(fork.entry, false, approvedLookup)
    })
  ).not.toThrow()
})

it('requires every provenance edge while accepting a shared proven ancestor', () => {
  const owner: DeviceEntry = {
    deviceId: 'owner',
    name: 'Owner',
    scope: 'runtime',
    grants: ['desktop-control'],
    pairedAt: 1,
    lastSeenAt: 1
  }
  const denied: DeviceEntry = { ...owner, deviceId: 'denied', grants: [] }
  const first: DeviceEntry = {
    deviceId: 'first',
    name: 'Phone',
    scope: 'mobile',
    parentDeviceId: owner.deviceId,
    pairedAt: 1,
    lastSeenAt: 1
  }
  const second: DeviceEntry = {
    ...first,
    deviceId: 'second',
    parentDeviceId: undefined,
    createdByDeviceId: owner.deviceId
  }
  const shared: DeviceEntry = {
    ...first,
    deviceId: 'shared',
    parentDeviceId: first.deviceId,
    forkedFrom: second.deviceId
  }
  const mixed: DeviceEntry = { ...first, deviceId: 'mixed', createdByDeviceId: denied.deviceId }
  const missing: DeviceEntry = { ...first, deviceId: 'missing', forkedFrom: 'absent' }
  const cyclic: DeviceEntry = { ...first, deviceId: 'cyclic', createdByDeviceId: 'cyclic' }
  const runtimeChild: DeviceEntry = {
    ...denied,
    deviceId: 'runtime-child',
    parentDeviceId: owner.deviceId
  }
  const devices = [owner, denied, first, second, shared, mixed, missing, cyclic, runtimeChild]
  const lookup = (id: string) => devices.find((device) => device.deviceId === id)
  const check = (device: DeviceEntry) =>
    requireBotBudgetOwner({
      caller: resolveRpcCallerIdentity({ pairedDeviceId: device.deviceId }),
      clientCapabilities: PHONE_APP,
      callerScope: callerScopeOf(device, false, lookup)
    })
  expect(() => check(first)).not.toThrow()
  expect(() => check(shared)).not.toThrow()
  expect(() => check(mixed)).toThrow(InvalidArgumentError)
  expect(() => check(missing)).toThrow(InvalidArgumentError)
  expect(() => check(cyclic)).toThrow(InvalidArgumentError)
  expect(() => check(runtimeChild)).toThrow(InvalidArgumentError)
})

// Relay, or a desktop passing the call on, shows no Origin or User-Agent to tell a browser by.
it('refuses a phone pairing whose connection does not say it is the installed app', () => {
  const change = (clientCapabilities?: readonly string[]) =>
    requireBotBudgetOwner({
      caller: { kind: 'paired-device', deviceId: 'owner-phone' },
      callerScope: { kind: 'mobile', budgetOwner: true },
      clientCapabilities
    })
  expect(() => change()).toThrow(InvalidArgumentError)
  expect(() => change(['bots.items.v1'])).toThrow(InvalidArgumentError)
  expect(() => change(PHONE_APP)).not.toThrow()
})
