// Perf contract for STA-33691 (introduced by #79428): every live streaming update produced a new
// rows array, causing mobileNativeChatEarlierSetupRows to allocate a Map and scan every retained
// row even in chats with zero Google setup cards. Reverting the fix fails the exact retained-row
// visit and Map/Set allocation ceilings across 100 streaming updates of 500 retained rows.
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { projectMobileNativeChatMessages } from '../projection/mobile-native-chat-projection'
import { useMobileNativeChatProjection } from '../projection/use-mobile-native-chat-projection'
import {
  projectMobileNativeChatTransientData,
  useMobileNativeChatTransientData
} from '../projection/use-mobile-native-chat-transient-data'
import type { MobileNativeChatPendingItem } from '../projection/mobile-native-chat-render-data'
import { useMobileNativeChatTurnDisclosure } from '../turn-state/use-mobile-native-chat-turn-disclosure'
import {
  mobileNativeChatEarlierSetupRows,
  noteMobileNativeChatSetupRowsTail
} from './mobile-native-chat-setup-run'

type Disclosure = ReturnType<typeof useMobileNativeChatTurnDisclosure>
const EMPTY_PENDING: MobileNativeChatPendingItem[] = []
const PROJECTION_SCOPE = ['scope-1'] as const

function textRow(
  id: string,
  role: 'user' | 'assistant',
  text: string,
  timestamp: number
): NativeChatMessage {
  return { id, role, blocks: [{ type: 'text', text }], timestamp, source: 'transcript' }
}

function setupRow(
  id: string,
  botId: string,
  runId: string,
  card: 'path' | 'services' | 'progress' | 'connected',
  timestamp: number
): NativeChatMessage {
  return {
    id,
    role: 'system',
    blocks: [{ type: 'text', text: `Google setup ${card}`, googleSetup: { botId, runId, card } }],
    timestamp,
    source: 'transcript'
  }
}

function botNoteRow(id: string, index: number, timestamp: number): NativeChatMessage {
  return {
    id,
    role: 'system',
    blocks: [],
    timestamp,
    source: 'transcript',
    botItemNote: {
      noteId: id,
      by: 'bot',
      entries: [
        {
          uid: `item-${index}`,
          number: index + 1,
          title: `Item ${index + 1}`,
          status: 'working',
          event: 'made'
        }
      ]
    }
  }
}

function automationRunRow(id: string, timestamp: number): NativeChatMessage {
  return {
    id,
    role: 'user',
    blocks: [{ type: 'text', text: 'Run daily check' }],
    timestamp,
    source: 'transcript',
    automationRun: {
      runId: 'auto-run-1',
      trigger: 'scheduled',
      instructionsLength: 10,
      automation: {
        id: 'auto-1',
        name: 'Daily check',
        enabled: true,
        nextRunAt: timestamp + 1_000,
        updatedAt: timestamp,
        dtstart: timestamp,
        rrule: '',
        workspaceId: 'ws-1'
      }
    }
  }
}

function ciEventRow(id: string, timestamp: number): NativeChatMessage {
  return {
    id,
    role: 'system',
    blocks: [
      {
        type: 'text',
        text: 'CI green on orca#1 at abc1234',
        presentation: 'pull-request-event'
      }
    ],
    timestamp,
    source: 'transcript'
  }
}

function trackRoleVisits(rows: readonly NativeChatMessage[]): {
  rows: NativeChatMessage[]
  visits: () => number
  reset: () => void
} {
  let count = 0
  return {
    rows: rows.map(
      (row) =>
        new Proxy(row, {
          get(target, prop, receiver) {
            if (prop === 'role') {
              count += 1
            }
            return Reflect.get(target, prop, receiver)
          }
        })
    ),
    visits: () => count,
    reset: () => {
      count = 0
    }
  }
}

function measureSetupScan(rows: readonly NativeChatMessage[]): {
  earlier: ReadonlySet<number>
  mapAllocs: number
  setAllocs: number
} {
  let mapAllocs = 0
  let setAllocs = 0
  const OriginalMap = globalThis.Map
  const OriginalSet = globalThis.Set
  globalThis.Map = new Proxy(OriginalMap, {
    construct(target, args, newTarget) {
      mapAllocs += 1
      return Reflect.construct(target, args, newTarget)
    }
  })
  globalThis.Set = new Proxy(OriginalSet, {
    construct(target, args, newTarget) {
      setAllocs += 1
      return Reflect.construct(target, args, newTarget)
    }
  })
  try {
    return { earlier: mobileNativeChatEarlierSetupRows(rows), mapAllocs, setAllocs }
  } finally {
    globalThis.Map = OriginalMap
    globalThis.Set = OriginalSet
  }
}

function makeHistory(count: number, withSetupCards: boolean): NativeChatMessage[] {
  const rows: NativeChatMessage[] = []
  for (let i = 0; i < count; i += 1) {
    if (withSetupCards && i === 10) {
      rows.push(setupRow(`setup-${i}`, 'bot-1', 'run-1', 'path', 1_000 + i))
    } else if (withSetupCards && i === 20) {
      rows.push(setupRow(`setup-${i}`, 'bot-1', 'run-1', 'progress', 1_000 + i))
    } else {
      rows.push(textRow(`m-${i}`, i % 2 === 0 ? 'user' : 'assistant', `Msg ${i}`, 1_000 + i))
    }
  }
  return rows
}

let tree: ReactTestRenderer | null = null
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
})

describe('mobileNativeChatEarlierSetupRows streaming performance contract (STA-33691 / #79428)', () => {
  it('avoids rescanning 500 retained rows and allocating Maps across 100 bridge streaming updates in ordinary chats', () => {
    const tracked = trackRoleVisits(makeHistory(500, false))
    let projection = projectMobileNativeChatTransientData({
      folded: tracked.rows,
      streaming: null,
      pending: [],
      imagePreviewsByMessageId: { 'm-0': ['file:///preview.png'] }
    })
    const initial = measureSetupScan(projection.data)
    expect(initial.earlier.size).toBe(0)
    expect(initial.mapAllocs).toBe(0)

    let setupScanVisits = 0
    let mapAllocs = 0
    let setAllocs = 0
    let stableRefs = 0
    let lastEarlier = initial.earlier

    for (let tick = 1; tick <= 100; tick += 1) {
      projection = projectMobileNativeChatTransientData(
        {
          folded: tracked.rows,
          streaming: `Token ${tick}`,
          pending: [],
          imagePreviewsByMessageId: { 'm-0': ['file:///preview.png'] }
        },
        projection
      )
      tracked.reset()
      const measured = measureSetupScan(projection.data)
      setupScanVisits += tracked.visits()
      mapAllocs += measured.mapAllocs
      setAllocs += measured.setAllocs
      if (measured.earlier === lastEarlier) {
        stableRefs += 1
      }
      lastEarlier = measured.earlier
    }

    // Before fix: 50,000 retained row visits and 100 Map allocations.
    expect(setupScanVisits).toBe(0)
    expect(mapAllocs).toBe(0)
    expect(setAllocs).toBe(0)
    expect(stableRefs).toBe(100)
  })

  it('reuses earlier setup indices without rescanning or reallocating across 100 bridge streaming updates with Google setup cards', () => {
    const tracked = trackRoleVisits(makeHistory(500, true))
    let projection = projectMobileNativeChatTransientData({
      folded: tracked.rows,
      streaming: null,
      pending: []
    })
    const initial = measureSetupScan(projection.data)
    expect(initial.earlier).toEqual(new Set([10]))
    expect(initial.mapAllocs).toBe(1)

    tracked.reset()
    let mapAllocs = 0
    let setAllocs = 0
    let stableRefs = 0
    let lastEarlier = initial.earlier

    for (let tick = 1; tick <= 100; tick += 1) {
      projection = projectMobileNativeChatTransientData(
        { folded: tracked.rows, streaming: `Token ${tick}`, pending: [] },
        projection
      )
      const measured = measureSetupScan(projection.data)
      mapAllocs += measured.mapAllocs
      setAllocs += measured.setAllocs
      if (measured.earlier === lastEarlier) {
        stableRefs += 1
      }
      lastEarlier = measured.earlier
    }

    // Before fix: 50,000 retained row visits, 100 Map allocations, 100 Set allocations, 0 stable refs.
    expect(tracked.visits()).toBe(0)
    expect(mapAllocs).toBe(0)
    expect(setAllocs).toBe(0)
    expect(stableRefs).toBe(100)
    expect(lastEarlier).toEqual(new Set([10]))
  })

  it('populates the folded prefix cache when mounted already streaming', () => {
    const tracked = trackRoleVisits(makeHistory(500, false))
    let projection = projectMobileNativeChatTransientData({
      folded: tracked.rows,
      streaming: 'Token 1',
      pending: []
    })
    const first = measureSetupScan(projection.data)
    expect(first.earlier.size).toBe(0)
    expect(first.mapAllocs).toBe(0)

    tracked.reset()
    let mapAllocs = 0
    for (let tick = 2; tick <= 100; tick += 1) {
      projection = projectMobileNativeChatTransientData(
        { folded: tracked.rows, streaming: `Token ${tick}`, pending: [] },
        projection
      )
      mapAllocs += measureSetupScan(projection.data).mapAllocs
    }
    expect(tracked.visits()).toBe(0)
    expect(mapAllocs).toBe(0)
  })

  it('avoids rescanning unchanged history across 100 structured tail streaming updates in ordinary chats', () => {
    const trackedHistory = trackRoleVisits(makeHistory(498, false))
    const tailUser = textRow('u-tail', 'user', 'Answer me', 2_000)
    let projection = projectMobileNativeChatMessages(
      [...trackedHistory.rows, tailUser, textRow('a-live', 'assistant', 'Token 0', 2_001)],
      'claude'
    )
    const initial = measureSetupScan(projection.rows)
    expect(initial.earlier.size).toBe(0)

    trackedHistory.reset()
    let mapAllocs = 0
    let setAllocs = 0

    for (let tick = 1; tick <= 100; tick += 1) {
      projection = projectMobileNativeChatMessages(
        [
          ...trackedHistory.rows,
          tailUser,
          textRow('a-live', 'assistant', `Token ${tick}`, 2_001 + tick)
        ],
        'claude',
        projection
      )
      const measured = measureSetupScan(projection.rows)
      mapAllocs += measured.mapAllocs
      setAllocs += measured.setAllocs
    }

    // Before fix: 49,800 retained history visits and 100 Map allocations.
    expect(trackedHistory.visits()).toBe(0)
    expect(mapAllocs).toBe(0)
    expect(setAllocs).toBe(0)
  })

  it('reuses earlier setup indices across 100 structured tail streaming updates with Google setup cards', () => {
    const trackedHistory = trackRoleVisits(makeHistory(498, true))
    const tailUser = textRow('u-tail', 'user', 'Answer me', 2_000)
    let projection = projectMobileNativeChatMessages(
      [...trackedHistory.rows, tailUser, textRow('a-live', 'assistant', 'Token 0', 2_001)],
      'claude'
    )
    const initial = measureSetupScan(projection.rows)
    expect(initial.earlier).toEqual(new Set([10]))

    trackedHistory.reset()
    let mapAllocs = 0
    let setAllocs = 0
    let stableRefs = 0
    let lastEarlier = initial.earlier

    for (let tick = 1; tick <= 100; tick += 1) {
      projection = projectMobileNativeChatMessages(
        [
          ...trackedHistory.rows,
          tailUser,
          textRow('a-live', 'assistant', `Token ${tick}`, 2_001 + tick)
        ],
        'claude',
        projection
      )
      const measured = measureSetupScan(projection.rows)
      mapAllocs += measured.mapAllocs
      setAllocs += measured.setAllocs
      if (measured.earlier === lastEarlier) {
        stableRefs += 1
      }
      lastEarlier = measured.earlier
    }

    // Before fix: 49,800 retained history visits, 100 Map allocations, 100 Set allocations.
    expect(trackedHistory.visits()).toBe(0)
    expect(mapAllocs).toBe(0)
    expect(setAllocs).toBe(0)
    expect(stableRefs).toBe(100)
    expect(lastEarlier).toEqual(new Set([10]))
  })

  it('preserves zero-scan lineage through useMobileNativeChatProjection with automation runs, hidden CI lines, and live streaming', () => {
    const history: NativeChatMessage[] = [
      automationRunRow('auto-0', 900),
      ciEventRow('ci-0', 950),
      ...makeHistory(496, false)
    ]
    const trackedHistory = trackRoleVisits(history)
    const tailUser = textRow('u-tail', 'user', 'Answer me', 2_000)
    let latestData: NativeChatMessage[] = []

    function Harness({
      messages,
      streaming
    }: {
      messages: NativeChatMessage[]
      streaming: string | null
    }): null {
      const folded = useMobileNativeChatProjection(messages, 'claude', PROJECTION_SCOPE, false)
      latestData = useMobileNativeChatTransientData(
        { folded, streaming, pending: EMPTY_PENDING },
        'scope-1'
      )
      return null
    }

    act(() => {
      tree = create(
        createElement(Harness, {
          messages: [
            ...trackedHistory.rows,
            tailUser,
            textRow('a-live', 'assistant', 'Token 0', 2_001)
          ],
          streaming: null
        })
      )
    })
    // Confirm the CI event row was actually dropped (so both foldAutomationRunCards and withoutPullRequestEventMessages allocated new arrays).
    expect(latestData.some((row) => row.id === 'ci-0')).toBe(false)
    expect(measureSetupScan(latestData).earlier.size).toBe(0)

    let setupScanVisits = 0
    let mapAllocs = 0
    for (let tick = 1; tick <= 20; tick += 1) {
      act(() => {
        tree!.update(
          createElement(Harness, {
            messages: [
              ...trackedHistory.rows,
              tailUser,
              textRow('a-live', 'assistant', `Token ${tick}`, 2_001 + tick)
            ],
            streaming: `Streaming ${tick}`
          })
        )
      })
      trackedHistory.reset()
      const measured = measureSetupScan(latestData)
      setupScanVisits += trackedHistory.visits()
      mapAllocs += measured.mapAllocs
      expect(measured.earlier.size).toBe(0)
    }
    // Reverting noteMobileNativeChatSetupRowsSubset in useMobileNativeChatProjection fails with 9,920+ visits.
    expect(setupScanVisits).toBe(0)
    expect(mapAllocs).toBe(0)
  })

  it('scans only the final subset array once when setup cards coexist with automation runs and hidden CI lines', () => {
    const history: NativeChatMessage[] = [
      automationRunRow('auto-0', 900),
      ciEventRow('ci-0', 950),
      ...makeHistory(496, true)
    ]
    const trackedHistory = trackRoleVisits(history)
    const tailUser = textRow('u-tail', 'user', 'Answer me', 2_000)
    let latestData: NativeChatMessage[] = []

    function Harness({
      messages,
      streaming
    }: {
      messages: NativeChatMessage[]
      streaming: string | null
    }): null {
      const folded = useMobileNativeChatProjection(messages, 'claude', PROJECTION_SCOPE, false)
      latestData = useMobileNativeChatTransientData(
        { folded, streaming, pending: EMPTY_PENDING },
        'scope-1'
      )
      return null
    }

    act(() => {
      tree = create(
        createElement(Harness, {
          messages: [
            ...trackedHistory.rows,
            tailUser,
            textRow('a-live', 'assistant', 'Token 0', 2_001)
          ],
          streaming: null
        })
      )
    })
    expect(latestData.some((row) => row.id === 'ci-0')).toBe(false)
    expect(measureSetupScan(latestData).earlier).toEqual(new Set([11]))

    act(() => {
      tree!.update(
        createElement(Harness, {
          messages: [
            ...trackedHistory.rows,
            tailUser,
            textRow('a-live', 'assistant', 'Token 1', 2_002)
          ],
          streaming: 'Streaming 1'
        })
      )
    })
    trackedHistory.reset()
    const measured = measureSetupScan(latestData)
    // Only the final filtered array (497 tracked history rows) is scanned — never intermediate automation-folded rows (which would double to 994 visits and 2 Maps).
    expect(trackedHistory.visits()).toBe(497)
    expect(measured.mapAllocs).toBe(1)
    expect(measured.earlier).toEqual(new Set([11]))
  })
})

describe('mobileNativeChatEarlierSetupRows correctness', () => {
  it('hides earlier cards per (botId, runId) across appends, replacements, truncations, prepends, and chat switches', () => {
    const u0 = textRow('u-0', 'user', 'Start', 1_000)
    const run1Step1 = setupRow('s-1', 'bot-1', 'run-1', 'path', 1_001)
    const run2Step1 = setupRow('s-2', 'bot-1', 'run-2', 'path', 1_002)
    const otherBotStep1 = setupRow('s-3', 'bot-2', 'run-1', 'path', 1_003)
    const run1Step2 = setupRow('s-4', 'bot-1', 'run-1', 'services', 1_004)
    const run2Step2 = setupRow('s-5', 'bot-1', 'run-2', 'progress', 1_005)

    // Initial multi-run projection: run-1 hides 1 (keeps 4), run-2 hides 2 (keeps 5), bot-2 keeps 3.
    let proj = projectMobileNativeChatMessages(
      [u0, run1Step1, run2Step1, otherBotStep1, run1Step2, run2Step2],
      'claude'
    )
    expect(mobileNativeChatEarlierSetupRows(proj.rows)).toEqual(new Set([1, 2]))

    // Appending a 3rd card for bot-1:run-1 via tail projection hides index 4 too, keeping index 6 visible.
    const run1Step3 = setupRow('s-6', 'bot-1', 'run-1', 'connected', 1_006)
    proj = projectMobileNativeChatMessages(
      [u0, run1Step1, run2Step1, otherBotStep1, run1Step2, run2Step2, run1Step3],
      'claude',
      proj
    )
    expect(mobileNativeChatEarlierSetupRows(proj.rows)).toEqual(new Set([1, 2, 4]))

    // Truncating the tail via tail lineage reveals index 4 again without leaking index 6.
    const truncated = proj.rows.slice(0, 6)
    noteMobileNativeChatSetupRowsTail(truncated, proj.rows, 6)
    expect(mobileNativeChatEarlierSetupRows(truncated)).toEqual(new Set([1, 2]))

    // Replacing the tail setup card with an ordinary row reveals index 4 again.
    proj = projectMobileNativeChatMessages(
      [
        u0,
        run1Step1,
        run2Step1,
        otherBotStep1,
        run1Step2,
        run2Step2,
        textRow('s-6', 'assistant', 'Done', 1_006)
      ],
      'claude',
      proj
    )
    expect(mobileNativeChatEarlierSetupRows(proj.rows)).toEqual(new Set([1, 2]))

    // History prepend shifts indices by +2 without reusing stale offsets.
    const older0 = textRow('old-0', 'user', 'Earlier', 500)
    const older1 = textRow('old-1', 'assistant', 'Earlier reply', 501)
    const prepended = projectMobileNativeChatMessages(
      [older0, older1, u0, run1Step1, run2Step1, otherBotStep1, run1Step2, run2Step2],
      'claude',
      proj
    )
    expect(mobileNativeChatEarlierSetupRows(prepended.rows)).toEqual(new Set([3, 4]))

    // Switching to a shorter chat without setup cards never leaks stale indices.
    const otherChat = projectMobileNativeChatMessages(
      [textRow('other-0', 'user', 'New chat', 3_000)],
      'claude'
    )
    expect(mobileNativeChatEarlierSetupRows(otherChat.rows).size).toBe(0)
  })

  it('keeps earlier setup cards hidden through useMobileNativeChatTurnDisclosure with folded bot item notes', () => {
    const folded: NativeChatMessage[] = [
      textRow('u-0', 'user', 'Connect Google', 1_000),
      botNoteRow('note-0', 0, 1_001),
      botNoteRow('note-1', 1, 1_002),
      setupRow('setup-1', 'bot-1', 'run-1', 'path', 1_003),
      setupRow('setup-2', 'bot-1', 'run-1', 'progress', 1_004),
      textRow('a-0', 'assistant', 'Working on it.', 1_005)
    ]

    let latest: Disclosure | null = null
    function Harness({ messages }: { messages: NativeChatMessage[] }): null {
      latest = useMobileNativeChatTurnDisclosure({
        messages,
        enabled: true,
        isWorking: true,
        workingStartedAt: 1_000,
        scopeKey: 'bot-setup-stream'
      })
      return null
    }

    let transient = projectMobileNativeChatTransientData({ folded, streaming: null, pending: [] })
    act(() => {
      tree = create(createElement(Harness, { messages: transient.data }))
    })
    expect(latest!.resolveRow(3, folded[3]!).foldedAway).toBe(true)
    expect(latest!.resolveRow(4, folded[4]!).foldedAway).toBeUndefined()

    transient = projectMobileNativeChatTransientData(
      { folded, streaming: 'Still streaming…', pending: [] },
      transient
    )
    act(() => {
      tree!.update(createElement(Harness, { messages: transient.data }))
    })
    expect(latest!.resolveRow(3, folded[3]!).foldedAway).toBe(true)
    expect(latest!.resolveRow(4, folded[4]!).foldedAway).toBeUndefined()
  })
})
