import { describe, expect, it } from 'vitest'
import type { PersistedUIState } from '../../shared/orca-profiles/persisted-ui-state-types'
import { EMPTY_BOT_MACHINE_GROUPS, renameBotMachine } from '../../shared/bots/bot-machine-groups'
import {
  botMachineGroupsSlotOf,
  readBotMachineGroups,
  writeBotMachineGroups,
  type BotMachineGroupsCaller
} from './bot-machine-groups-store'

const RS = 'aaaaaaaa-0000-4000-8000-000000000001'
const ME = 'acct-owner'
const GUEST = 'acct-guest'

type Slots = Pick<PersistedUIState, 'botMachineGroupsByAccount'>
function host(signedInAs: string | null, deviceAccounts: Record<string, string> = {}) {
  let ui: Slots = {}
  const runtime = {
    getConnectorCloud: () => ({ signedInAccount: () => signedInAs }),
    pairedDeviceAccount: (deviceId: string) => {
      const id = deviceAccounts[deviceId]
      return id ? { id, name: id } : null
    },
    getUIState: () => ui,
    updateUIState: (updates: Slots) => {
      ui = { ...ui, ...updates }
    }
  }
  const device = (deviceId: string, extra: Partial<BotMachineGroupsCaller> = {}) =>
    botMachineGroupsSlotOf({
      caller: { kind: 'paired-device', deviceId },
      clientKind: 'mobile',
      runtime,
      ...extra
    })
  return { runtime, device, ui: () => ui }
}
const named = (title: string, at: number) =>
  renameBotMachine(EMPTY_BOT_MACHINE_GROUPS, RS, title, at)

describe('botMachineGroupsSlotOf', () => {
  it('gives the owner’s phone and the owner’s window the same slot', () => {
    const h = host(ME, { phone: ME })
    const window = botMachineGroupsSlotOf({ caller: { kind: 'desktop' }, runtime: h.runtime })
    expect(h.device('phone')).toBe(window)
    expect(window).toContain(ME)
  })

  it('gives a device that named no account no slot instead of the owner’s', () => {
    const h = host(ME, { phone: ME })
    expect(h.device('unknown-device')).toBeNull()
    expect(host(null).device('unknown-device')).toBeNull()
  })

  it('gives another account no slot on a host signed in to someone else', () => {
    expect(host(ME, { laptop: GUEST }).device('laptop')).toBeNull()
  })

  it('keeps accounts apart on a server that is signed in to none', () => {
    const h = host(null, { mine: ME, theirs: GUEST })
    expect(h.device('mine')).not.toBeNull()
    expect(h.device('theirs')).not.toBeNull()
    expect(h.device('mine')).not.toBe(h.device('theirs'))
  })

  it('reads a paired desktop’s account from its own connection', () => {
    const h = host(ME)
    const runtime = {
      ...h.runtime,
      pairedDeviceAccount: (_deviceId: string, claim?: { id: string; name: string } | null) =>
        claim ?? null
    }
    const slot = botMachineGroupsSlotOf({
      caller: { kind: 'paired-device', deviceId: 'mac' },
      clientKind: 'runtime',
      deviceSelf: { orcaAccount: () => ({ id: ME, name: 'Owner' }) },
      runtime
    })
    expect(slot).toBe(botMachineGroupsSlotOf({ caller: { kind: 'desktop' }, runtime }))
  })

  it('gives agents, plugins, teammates of a shared agent and unknown callers no slot', () => {
    const h = host(ME, { phone: ME })
    expect(botMachineGroupsSlotOf({ runtime: h.runtime })).toBeNull()
    expect(botMachineGroupsSlotOf({ caller: { kind: 'local-cli' }, runtime: h.runtime })).toBeNull()
    expect(
      botMachineGroupsSlotOf({
        caller: { kind: 'paired-device', deviceId: 'phone', agent: true },
        runtime: h.runtime
      })
    ).toBeNull()
    expect(h.device('phone', { plugin: { key: 'p' } })).toBeNull()
    expect(
      h.device('phone', { callerScope: { kind: 'bot-share', botId: 'b', accountId: ME } })
    ).toBeNull()
  })

  it('keeps a signed-out computer’s own window apart from every account', () => {
    const h = host(null, { phone: ME })
    const window = botMachineGroupsSlotOf({ caller: { kind: 'desktop' }, runtime: h.runtime })
    expect(window).not.toBeNull()
    expect(window).not.toBe(h.device('phone'))
  })
})

describe('writeBotMachineGroups', () => {
  it('lets a fresh client read what another client saved for the same account', () => {
    const h = host(null, { mac: ME, phone: ME })
    const saved = writeBotMachineGroups(h.runtime, h.device('mac')!, named('RS4000', 100), 0)
    expect(saved.saved).toBe(true)
    // The phone has never held a copy: it reads the slot its own connection resolves to.
    const fresh = readBotMachineGroups(h.runtime.getUIState(), h.device('phone')!)
    expect(fresh.machines[RS]).toEqual({ title: 'RS4000' })
    expect(fresh).toEqual(saved.groups)
  })

  it('never shows or changes one account’s layout through another’s slot', () => {
    const h = host(null, { mine: ME, theirs: GUEST })
    writeBotMachineGroups(h.runtime, h.device('mine')!, named('RS4000', 100), 0)
    expect(readBotMachineGroups(h.runtime.getUIState(), h.device('theirs')!)).toEqual(
      EMPTY_BOT_MACHINE_GROUPS
    )
    writeBotMachineGroups(h.runtime, h.device('theirs')!, named('Theirs', 200), 0)
    expect(readBotMachineGroups(h.runtime.getUIState(), h.device('mine')!).machines[RS]).toEqual({
      title: 'RS4000'
    })
  })

  it('keeps the newer copy when a client comes back with an edit made on an old one', () => {
    const h = host(null, { mac: ME, phone: ME })
    const slot = h.device('mac')!
    const first = writeBotMachineGroups(h.runtime, slot, named('RS4000', 100), 0).groups
    const newer = writeBotMachineGroups(h.runtime, slot, named('Build box', 200), first.updatedAt)
    // The phone edited the first copy while offline.
    const stale = writeBotMachineGroups(h.runtime, slot, named('Old name', 150), first.updatedAt)
    expect(stale).toEqual({ saved: false, groups: newer.groups })
    expect(readBotMachineGroups(h.runtime.getUIState(), slot).machines[RS]).toEqual({
      title: 'Build box'
    })
    // After adopting the returned copy its next edit lands.
    const retried = writeBotMachineGroups(
      h.runtime,
      slot,
      renameBotMachine(stale.groups, RS, 'RS4000', 300),
      stale.groups.updatedAt
    )
    expect(retried.saved).toBe(true)
  })

  it('refuses a first write from a client that has not read the copy already held', () => {
    const h = host(null, { mac: ME })
    const slot = h.device('mac')!
    writeBotMachineGroups(h.runtime, slot, named('RS4000', 100), 0)
    expect(writeBotMachineGroups(h.runtime, slot, named('Blank start', 999), 0).saved).toBe(false)
  })

  it('stamps a saved copy later than the one it replaces and drops malformed input', () => {
    const h = host(null, { mac: ME })
    const slot = h.device('mac')!
    const first = writeBotMachineGroups(h.runtime, slot, named('RS4000', 500), 0).groups
    const second = writeBotMachineGroups(
      h.runtime,
      slot,
      { updatedAt: 1, machines: { [RS]: { title: 7 } }, overrides: 'x' },
      first.updatedAt
    )
    expect(second.groups).toEqual({ ...EMPTY_BOT_MACHINE_GROUPS, updatedAt: 501 })
  })
})
