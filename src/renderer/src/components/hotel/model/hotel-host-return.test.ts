import { describe, expect, it } from 'vitest'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { buildHotelResidents, type HotelSourceSession } from './hotel-residents'
import {
  applyHotelHostVerdicts,
  HOTEL_TITLE_RECHECK_MS,
  hotelHostContactId,
  hotelReconfirmDue,
  hotelReconfirmKey,
  noteHotelHostContacts,
  type HotelHostVerdict
} from './hotel-host-return'

const HOST = toRuntimeExecutionHostId('env-1')
const RETURN = 5_000
const NOW = RETURN + 100

function entry(observedAt: number, state: AgentStatusEntry['state'] = 'waiting'): AgentStatusEntry {
  return {
    state,
    prompt: 'write the docs',
    updatedAt: observedAt,
    stateStartedAt: observedAt,
    paneKey: 'tab-1:leaf-1',
    stateHistory: []
  }
}

function source(paneKey: string, overrides: Partial<HotelSourceSession> = {}): HotelSourceSession {
  return {
    paneKey,
    hostId: HOST,
    hostAvailable: true,
    projectId: 'repo-1',
    projectName: 'orca',
    worktreeId: 'wt-1',
    worktreeName: 'main',
    workspaceKind: 'worktree',
    tabId: paneKey.split(':')[0] ?? '',
    leafId: paneKey.split(':')[1] ?? null,
    agentType: 'claude',
    rowState: 'waiting',
    task: '',
    entry: entry(RETURN - 1000),
    chatSessionId: null,
    hasLivePty: true,
    subagents: [],
    ...overrides
  }
}

const contacts = new Map([[HOST, { id: 'run-b|1|1', since: RETURN }]])
const keyOf = (paneKey: string): string => `${HOST}|${paneKey}|${RETURN}`

describe('host contact', () => {
  it('is new on a restart and on a reconnect to the same run', () => {
    const before = hotelHostContactId({ runtimeId: 'run-a', hostContactEpoch: 1 })
    expect(hotelHostContactId({ runtimeId: 'run-b', hostContactEpoch: 1 })).not.toBe(before)
    expect(hotelHostContactId({ runtimeId: 'run-a', hostContactEpoch: 2 })).not.toBe(before)
    expect(
      hotelHostContactId({ runtimeId: 'run-a', hostContactEpoch: 1, connectionGeneration: 3 })
    ).not.toBe(before)
    expect(hotelHostContactId({ runtimeId: 'run-a', hostContactEpoch: 1 })).toBe(before)
  })

  it('starts its clock when first seen or new, and keeps it otherwise', () => {
    const first = noteHotelHostContacts(new Map(), new Map([[HOST, 'a']]), 100)
    expect([...first]).toEqual([[HOST, { id: 'a', since: 100 }]])
    expect(noteHotelHostContacts(first, new Map([[HOST, 'a']]), 900)).toBe(first)
    // A host that stops answering reports no contact; its last is kept until contact is seen again.
    expect(noteHotelHostContacts(first, new Map(), 900)).toBe(first)
    expect(noteHotelHostContacts(first, new Map([[HOST, 'b']]), RETURN).get(HOST)).toEqual({
      id: 'b',
      since: RETURN
    })
  })
})

describe('applyHotelHostVerdicts', () => {
  it('asks only about terminal residents on a paired host with evidence older than the contact', () => {
    expect(hotelReconfirmKey(source('tab-1:leaf-1'), contacts)).toBe(keyOf('tab-1:leaf-1'))
    // Evidence since then, chats, other hosts, and hosts with no known contact are taken as read.
    const fresh = source('tab-1:leaf-1', { entry: entry(RETURN + 1) })
    expect(hotelReconfirmKey(fresh, contacts)).toBeNull()
    expect(hotelReconfirmKey(source('chat:s1', { chatSessionId: 's1' }), contacts)).toBeNull()
    expect(hotelReconfirmKey(source('tab-1:leaf-1', { hostId: 'local' }), contacts)).toBeNull()
    expect(hotelReconfirmKey(source('tab-1:leaf-1'), new Map())).toBeNull()
    // A title-only row has no evidence time: it is asked about too.
    expect(hotelReconfirmKey(source('tab-2:leaf-2', { entry: null }), contacts)).not.toBeNull()
  })

  it('drops one that ended, keeps one whose state the host vouches for, and holds the rest unconfirmed', () => {
    const panes = ['tab-1:leaf-1', 'tab-2:leaf-2', 'tab-3:leaf-3', 'tab-4:leaf-4', 'tab-5:leaf-5']
    const verdicts = new Map<string, HotelHostVerdict>([
      [keyOf('tab-2:leaf-2'), { kind: 'ended', at: NOW }],
      [keyOf('tab-3:leaf-3'), { kind: 'running', state: 'needs-you', at: NOW }],
      [keyOf('tab-4:leaf-4'), { kind: 'unconfirmed', at: NOW }],
      // An agent runs there, but the host's current state is not the old claim.
      [keyOf('tab-5:leaf-5'), { kind: 'running', state: 'working', at: NOW }]
    ])
    const confirmed = applyHotelHostVerdicts(
      panes.map((pane) => source(pane)),
      contacts,
      verdicts,
      NOW
    )
    expect(confirmed.map((entry) => [entry.paneKey, entry.reconfirming ?? false])).toEqual([
      ['tab-1:leaf-1', true],
      ['tab-3:leaf-3', false],
      ['tab-4:leaf-4', true],
      ['tab-5:leaf-5', true]
    ])
    // No needs-you claim is shown that the host has not confirmed.
    const residents = buildHotelResidents(confirmed, NOW)
    expect(residents.map((resident) => [resident.state, resident.reason])).toEqual([
      ['unknown', 'unconfirmed'],
      ['needs-you', 'awaiting-input'],
      ['unknown', 'unconfirmed'],
      ['unknown', 'unconfirmed']
    ])
  })

  it('does not take a vouched parent’s old children, activity or background wait as current', () => {
    const parent = source('tab-8:leaf-8', {
      rowState: 'working',
      entry: {
        ...entry(RETURN - 1000, 'working'),
        toolInput: 'Editing parser.ts',
        workingMode: 'monitoring'
      },
      subagents: [
        { id: 'child', name: 'tests', kind: 'agent', displayState: 'working', settled: false }
      ]
    })
    const working: HotelHostVerdict = { kind: 'running', state: 'working', at: NOW }
    const confirmed = applyHotelHostVerdicts(
      [parent],
      contacts,
      new Map([[keyOf('tab-8:leaf-8'), working]]),
      NOW
    )
    const residents = buildHotelResidents(confirmed, NOW)
    expect(
      residents.map((resident) => [
        resident.kind,
        resident.state,
        resident.reason,
        resident.activity ?? null
      ])
    ).toEqual([
      // Working, as the host says: not the old background-work mode, tool line or child claim.
      ['session', 'working', 'working', null],
      ['subagent', 'unknown', 'stale', null]
    ])
    // An old background wait is a finer claim than the host's "working": not confirmed by it.
    const waitingExternally = source('tab-9:leaf-9', {
      rowState: 'working',
      entry: {
        ...entry(RETURN - 1000, 'working'),
        workingMode: 'monitoring',
        mainAgent: { state: 'done', outcome: 'success', stateStartedAt: RETURN - 1500 },
        children: [
          {
            id: 'wait-1',
            kind: 'command',
            state: 'working',
            membership: 'live',
            firstObservedAt: RETURN - 1400,
            observedAt: RETURN - 1100,
            stoppable: true,
            invocation: { invocationId: 'inv-1', generation: 1 }
          }
        ]
      }
    })
    const [held] = applyHotelHostVerdicts(
      [waitingExternally],
      contacts,
      new Map([[keyOf('tab-9:leaf-9'), working]]),
      NOW
    )
    expect(held?.reconfirming).toBe(true)
  })

  it('takes a report made since the contact as read, whatever the host said before it', () => {
    const verdicts = new Map<string, HotelHostVerdict>([
      [keyOf('tab-1:leaf-1'), { kind: 'unconfirmed', at: NOW }]
    ])
    const reported = source('tab-1:leaf-1', { entry: entry(RETURN + 10) })
    expect(applyHotelHostVerdicts([reported], contacts, verdicts, NOW)).toEqual([reported])
  })

  it('asks again after later contact, whatever was said before it', () => {
    const verdicts = new Map<string, HotelHostVerdict>([
      [keyOf('tab-1:leaf-1'), { kind: 'running', state: 'needs-you', at: NOW }]
    ])
    const later = new Map([[HOST, { id: 'run-b|2|1', since: RETURN * 2 }]])
    const [shown] = applyHotelHostVerdicts([source('tab-1:leaf-1')], later, verdicts, RETURN * 2)
    expect(shown?.reconfirming).toBe(true)
  })

  it('asks again about a title-only row it hid, so a new agent in that pane reappears', () => {
    const titled = source('tab-6:leaf-6', { entry: null, rowState: 'working' })
    const key = keyOf('tab-6:leaf-6')
    const ended: HotelHostVerdict = { kind: 'ended', at: NOW }
    expect(applyHotelHostVerdicts([titled], contacts, new Map([[key, ended]]), NOW)).toEqual([])
    // Not before the interval, then again; a row with evidence time is never asked twice.
    expect(hotelReconfirmDue(titled, ended, NOW + HOTEL_TITLE_RECHECK_MS - 1)).toBe(false)
    expect(hotelReconfirmDue(titled, ended, NOW + HOTEL_TITLE_RECHECK_MS)).toBe(true)
    expect(hotelReconfirmDue(source('tab-1:leaf-1'), ended, NOW + HOTEL_TITLE_RECHECK_MS)).toBe(
      false
    )
    // The host now vouches for an agent working there: it is shown again.
    const later = NOW + HOTEL_TITLE_RECHECK_MS
    const running: HotelHostVerdict = { kind: 'running', state: 'working', at: later }
    expect(applyHotelHostVerdicts([titled], contacts, new Map([[key, running]]), later)).toEqual([
      titled
    ])
    expect(hotelReconfirmDue(titled, running, later + HOTEL_TITLE_RECHECK_MS)).toBe(false)
  })

  it('asks again when a title-only row now claims a state its cached answer did not vouch for', () => {
    const key = keyOf('tab-7:leaf-7')
    const working: HotelHostVerdict = { kind: 'running', state: 'working', at: NOW }
    // The pane's title now asks for the owner, but the cached answer was "working": not shown as
    // needs-you, and asked about again once the interval has passed.
    const waiting = source('tab-7:leaf-7', { entry: null, rowState: 'waiting' })
    const [held] = applyHotelHostVerdicts([waiting], contacts, new Map([[key, working]]), NOW)
    expect(held?.reconfirming).toBe(true)
    expect(hotelReconfirmDue(waiting, working, NOW + HOTEL_TITLE_RECHECK_MS - 1)).toBe(false)
    expect(hotelReconfirmDue(waiting, working, NOW + HOTEL_TITLE_RECHECK_MS)).toBe(true)
    // The host now vouches for the permission prompt: the row is shown as needing the owner.
    const later = NOW + HOTEL_TITLE_RECHECK_MS
    const permission: HotelHostVerdict = { kind: 'running', state: 'needs-you', at: later }
    const shown = applyHotelHostVerdicts([waiting], contacts, new Map([[key, permission]]), later)
    expect(shown).toEqual([waiting])
    expect(buildHotelResidents(shown, later).map((resident) => resident.state)).toEqual([
      'needs-you'
    ])
  })
})
