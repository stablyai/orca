// #46490: one status write used to rescan the fleet and regroup every Activity thread.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import { AcceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import * as cap from '../events/activity-event-cap'
import * as ordered from '../events/activity-ordered-index'
import * as pane from '../events/activity-pane-events'
import { buildActivityEvents } from '../events/activity-event-builder'
import * as builder from './activity-thread-builder'
import * as presentation from './activity-thread-presentation'
import {
  seedFleet,
  updatePane,
  toggleFleetTab,
  seedPlacedFleet,
  fleetLayout
} from './activity-thread-fleet.test-fixture'
import { BASE_NOW, paneKeyForTab } from './activity-thread-projection.test-fixture'
import {
  getActivityThreadInputs,
  readActivityThreadSnapshot,
  readActivityInboxThreadSnapshot,
  type ActivityThreadMode
} from './activity-thread-projection'
import { activityEventsArgsFromStoreData } from './use-agent-pane-thread-store-data'

const initial = useAppStore.getState()

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_NOW)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.advanceTimersByTime(2000)
  useAppStore.setState(initial, true)
  vi.useRealTimers()
})

function read(mode: ActivityThreadMode) {
  return readActivityThreadSnapshot(mode, getActivityThreadInputs(mode)).allThreads
}

function measure(
  mode: ActivityThreadMode,
  expected: { gets: number; paneBuilds: number; eventTitles: number; liveTitles: number },
  { inbox, readLive }: { inbox?: boolean; readLive?: boolean } = {}
) {
  const proto = AcceptedAgentStatuses.prototype
  const scans = [
    vi.spyOn(proto, 'entries'),
    vi.spyOn(proto, 'keys'),
    vi.spyOn(proto, 'values'),
    vi.spyOn(proto, 'forEach'),
    vi.spyOn(proto, Symbol.iterator)
  ]
  const scanCount = () => scans.reduce((count, spy) => count + spy.mock.calls.length, 0)
  const get = vi.spyOn(proto, 'get')
  const paneBuild = vi.spyOn(pane, 'buildPaneActivityEvents')
  const collect = vi.spyOn(ordered, 'collectOrdered')
  const collectTail = vi.spyOn(ordered, 'collectFromRank')
  const fullCap = vi.spyOn(cap, 'capActivityEventsWithHistory')
  const fullBuild = vi.spyOn(builder, 'buildAgentPaneThreads')
  const eventTitle = vi.spyOn(presentation, 'paneTitleForEvent')
  const liveTitle = vi.spyOn(presentation, 'paneTitleForEntry')
  const inputs = getActivityThreadInputs(mode)
  expect(scanCount()).toBe(0)
  const threads = readActivityThreadSnapshot(mode, inputs).allThreads
  const liveThreads = readLive ? readActivityThreadSnapshot('live', inputs).allThreads : null
  const inboxThreads = inbox ? readActivityInboxThreadSnapshot(inputs).allThreads : null
  const work = {
    scans: scanCount(),
    gets: get.mock.calls.length,
    paneBuilds: paneBuild.mock.calls.length,
    materializations: collect.mock.calls.length + collectTail.mock.calls.length,
    fullCaps: fullCap.mock.calls.length,
    fullBuilds: fullBuild.mock.calls.length,
    eventTitles: eventTitle.mock.calls.length,
    liveTitles: liveTitle.mock.calls.length
  }
  vi.restoreAllMocks()
  const { storeData, chatNames } = getActivityThreadInputs(mode)
  const cold = buildActivityEvents(activityEventsArgsFromStoreData(storeData, chatNames, BASE_NOW))
  expect(threads).toEqual(
    builder.buildAgentPaneThreads({
      ...cold,
      events:
        mode === 'all'
          ? cold.events
          : cold.events.filter((e) => cold.liveAgentByPaneKey[e.entry.paneKey]),
      generatedTitlesEnabled: storeData.generatedTitlesEnabled
    })
  )
  if (liveThreads) {
    expect(liveThreads).toEqual(threads.filter((t) => cold.liveAgentByPaneKey[t.paneKey]))
  }
  if (inboxThreads) {
    const listed = new Set(threads.map((t) => t.paneKey))
    const overflow = builder.buildAgentPaneThreads({
      events: cold.readOverflow.filter((e) => !listed.has(e.entry.paneKey)),
      liveAgentByPaneKey: {},
      paneEntryByPaneKey: cold.paneEntryByPaneKey
    })
    expect(inboxThreads).toEqual(threads.concat(overflow))
  }
  const noBuilds = { materializations: 0, fullCaps: 0, fullBuilds: 0 }
  expect(work).toEqual({ ...expected, ...noBuilds, scans: 0 })
  return threads
}

function readFleet() {
  const raw = getActivityThreadInputs('all')
  const work = { scans: 0, visits: 0, gets: 0, has: 0 }
  const agentStatusByPaneKey = new Proxy(raw.storeData.agentStatusByPaneKey, {
    get(target, key, receiver) {
      if (key === 'get' || key === 'has') {
        return (paneKey: string) => {
          work[key === 'get' ? 'gets' : 'has']++
          return target[key](paneKey)
        }
      }
      if (key === 'entries' || key === 'values' || key === 'keys' || key === Symbol.iterator) {
        return function* () {
          work.scans++
          for (const row of target[key]()) {
            work.visits++
            yield row
          }
        }
      }
      if (key === 'forEach') {
        work.scans++
        return target.forEach.bind(target)
      }
      return Reflect.get(target, key, receiver)
    }
  })
  const inputs = { ...raw, storeData: { ...raw.storeData, agentStatusByPaneKey } }
  readActivityThreadSnapshot('all', inputs)
  const live = readActivityThreadSnapshot('live', inputs).allThreads.length
  const inbox = readActivityInboxThreadSnapshot(inputs).allThreads.length
  return { ...work, live, inbox }
}

describe.each([100, 1000])('one changed pane in %i', (size) => {
  it('reads live for the first time after all updated without revisiting statuses', () => {
    const keys = seedFleet(size)
    read('all')
    updatePane(keys[size - 1], { state: 'working' })
    const updated = read('all')
    expect(read('all')).toBe(updated)
    expect(readFleet()).toEqual({ scans: 0, visits: 0, gets: 0, has: 0, live: 1, inbox: size })
  })

  it.each([true, false])(
    'patches a real tab and pane lifecycle with addressed writes = %s',
    (addressed) => {
      expect(seedPlacedFleet(size)).toBe(size)
      const key = paneKeyForTab('added')
      const store = useAppStore.getState()
      expect(store.agentStatusByPaneKey.replacementCount).toBe(0)
      expect(readFleet().live).toBe(size)
      toggleFleetTab(true, addressed)
      store.setAgentStatus(key, { state: 'working', prompt: 'task' })
      const add = readFleet()
      store.setAgentStatus(key, { state: 'done', prompt: 'task' })
      const flip = readFleet()
      store.acknowledgeAgents([key])
      const ack = readFleet()
      store.applyActivityClearedAt({ [key]: BASE_NOW })
      const clear = readFleet()
      store.removeAgentStatus(key)
      toggleFleetTab(false, addressed)
      const remove = readFleet()
      const base = { scans: 0, visits: 0, gets: 1, has: 0, live: size, inbox: size }
      expect({ add, flip, ack, clear, remove }).toEqual({
        add: { ...base, live: size + 1, inbox: size + 1 },
        flip: { ...base, inbox: size + 1 },
        ack: { ...base, inbox: size + 1 },
        clear: base,
        remove: base
      })
    }
  )

  it('ignores decorative writes and retains a burst of status updates between reads', () => {
    const keys = seedFleet(size)
    readFleet()
    for (let i = 0; i < 25; i++) {
      useAppStore.setState({ runtimePaneTitlesByTabId: { 'f-1': { 1: `spinner ${i}` } } })
      useAppStore.setState({ terminalLayoutsByTabId: { 'f-1': fleetLayout() } })
    }
    updatePane(keys[0], { state: 'working' })
    const decorated = readFleet()
    for (let i = 0; i < 25; i++) {
      updatePane(keys[0], { prompt: `line ${i}` })
    }
    const burst = readFleet()
    const expected = { scans: 0, visits: 0, gets: 1, has: 0, live: 1, inbox: size }
    expect({ decorated, burst }).toEqual({ decorated: expected, burst: expected })
  })

  it('shares a membership delta across all, live and overflow', () => {
    const keys = seedFleet(size, (i) => (i < 2 ? { state: 'working' } : {}))
    readActivityInboxThreadSnapshot(getActivityThreadInputs('all'))
    expect(read('live')).toHaveLength(2)
    useAppStore.setState((s) => ({
      agentStatusByPaneKey: s.agentStatusByPaneKey.replace([[keys[0], null]])
    }))
    expect(
      measure(
        'all',
        { gets: 1, paneBuilds: 0, eventTitles: 0, liveTitles: 0 },
        { inbox: true, readLive: true }
      )
    ).toHaveLength(81)
  })

  it('adds a new live pane to an existing tab', () => {
    const keys = seedFleet(size)
    const key = keys[0]
    const original = useAppStore.getState().agentStatusByPaneKey.get(key)!
    useAppStore.setState((s) => ({
      agentStatusByPaneKey: s.agentStatusByPaneKey.replace([[key, null]])
    }))
    expect(read('all')).toHaveLength(80)
    useAppStore.setState((s) => ({
      agentStatusByPaneKey: s.agentStatusByPaneKey.replace([
        [key, { ...original, state: 'working' }]
      ])
    }))
    expect(measure('all', { gets: 1, paneBuilds: 1, eventTitles: 1, liveTitles: 1 })).toHaveLength(
      81
    )
  })

  it('deletes a top head, promoting the first overflow pane and patching the inbox', () => {
    const keys = seedFleet(size)
    expect(readActivityInboxThreadSnapshot(getActivityThreadInputs('all')).allThreads).toHaveLength(
      size
    )
    useAppStore.setState((s) => ({
      agentStatusByPaneKey: s.agentStatusByPaneKey.replace([[keys[0], null]])
    }))
    expect(
      measure('all', { gets: 1, paneBuilds: 0, eventTitles: 1, liveTitles: 0 }, { inbox: true }).at(
        -1
      )?.paneKey
    ).toBe(keys[80])
  })

  it('patches one changed read overflow thread in the inbox', () => {
    const keys = seedFleet(size)
    const before = readActivityInboxThreadSnapshot(getActivityThreadInputs('all'))
    updatePane(keys[size - 1], { prompt: 'new prompt' })
    expect(
      measure('all', { gets: 1, paneBuilds: 1, eventTitles: 1, liveTitles: 0 }, { inbox: true })
    ).toHaveLength(80)
    const after = readActivityInboxThreadSnapshot(getActivityThreadInputs('all'))
    expect(after.allThreads[80]).toBe(before.allThreads[80])
  })

  it('promotes the first read overflow pane', () => {
    const keys = seedFleet(size)
    expect(read('all')).toHaveLength(80)
    updatePane(keys[0], { state: 'working' })
    expect(
      measure('all', { gets: 1, paneBuilds: 1, eventTitles: 2, liveTitles: 1 }).at(-1)?.paneKey
    ).toBe(keys[80])
  })

  it('evicts the last reserved read pane', () => {
    const keys = seedFleet(size, (i) => (i === 0 ? { state: 'working' } : {}))
    expect(read('all').at(-1)?.paneKey).toBe(keys[80])
    updatePane(keys[0], { state: 'done' })
    expect(measure('all', { gets: 1, paneBuilds: 1, eventTitles: 1, liveTitles: 0 })).toHaveLength(
      80
    )
  })

  it.each(['all', 'live'] as const)('retains untouched working threads in %s', (mode) => {
    const keys = seedFleet(size, () => ({ state: 'working' }))
    const before = read(mode)
    updatePane(keys[0], { prompt: 'changed' })
    const after = measure(mode, {
      gets: mode === 'live' ? 2 : 1,
      paneBuilds: 1,
      eventTitles: 1,
      liveTitles: 1
    })
    expect(after).toHaveLength(size)
    expect(after.slice(1).every((thread, i) => thread === before[i + 1])).toBe(true)
  })

  it.each([0, 1])('skips a done write with %i live panes at the tail', (live) => {
    const keys = seedFleet(size, (i) => (i >= size - live ? { state: 'working' } : {}))
    const before = read('live')
    expect(before).toHaveLength(live)
    updatePane(keys[0], { prompt: 'changed' })
    expect(
      measure('live', { gets: live ? 2 : 1, paneBuilds: live, eventTitles: 0, liveTitles: 0 })
    ).toBe(before)
  })

  it('drops an acknowledged unread overflow pane without regrouping the others', () => {
    const keys = seedFleet(size, undefined, false)
    expect(read('all')).toHaveLength(size)
    useAppStore.setState((s) => ({
      acknowledgedAgentsByPaneKey: replaceRecordEntries(s.acknowledgedAgentsByPaneKey, [
        [keys[size - 1], BASE_NOW]
      ])
    }))
    expect(measure('all', { gets: 1, paneBuilds: 1, eventTitles: 0, liveTitles: 0 })).toHaveLength(
      size - 1
    )
  })
})

it.each([1900, 19000])('promotes one read pane among %i panes including 25 live', (size) => {
  const keys = seedFleet(size, (i) => (i >= size - 25 ? { state: 'working' } : {}))
  expect(read('all')).toHaveLength(105)
  updatePane(keys[0], { state: 'working' })
  expect(measure('all', { gets: 1, paneBuilds: 1, eventTitles: 2, liveTitles: 1 })).toHaveLength(
    106
  )
})
