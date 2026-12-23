// A teammate's usage on this machine adds its own Teammates segment and leaves everything the owner
// saw before exactly as it was: the rows, the Orca / Agents / Other terminals split, and no segment
// at all when nothing is shared.
import { describe, expect, it } from 'vitest'
import type {
  MemorySnapshot,
  TeammateMemory
} from '../../../../../../shared/diagnostics/process-stats-types'
import type { Translate } from '@/i18n/use-translate'
import { mergeSnapshotAndSessions } from '../workspace-attribution/merge-snapshot-and-sessions'
import { teammateResourceRows } from '../workspace-attribution/resource-teammate-rows'
import { requiresKillConfirmation } from '../session-actions/resource-session-kill-confirmation'
import { readAgentPaneKeys, splitSnapshotByOwner } from './resource-owner-split'
import { useAppStore } from '@/store'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { toWebTerminalSurfaceTabId } from '../../../../../../shared/workspace-layout/terminal-surface-id'

const MB = 1024 * 1024
const none = { has: () => false }

const owner = {
  app: { memory: 900 * MB },
  agentProcesses: { cpu: 2, memory: 300 * MB },
  worktrees: [
    {
      worktreeId: 'repo::/w',
      worktreeName: 'w',
      repoId: 'repo',
      repoName: 'repo',
      cpu: 3,
      memory: 500 * MB,
      history: [],
      sessions: [{ sessionId: 'repo::/w@@a', paneKey: null, pid: 7, cpu: 3, memory: 500 * MB }]
    }
  ]
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the split and merge read only these fields.
const ownerOnly = owner as unknown as MemorySnapshot

const mate: TeammateMemory = {
  teammateId: 'usr_mate',
  name: 'Mate',
  cpu: 12,
  memory: 700 * MB,
  history: [],
  sessions: [{ sessionId: 'teammate-terminal:1', paneKey: null, pid: 9, cpu: 5, memory: 300 * MB }],
  chats: [{ agentSessionId: 'c', agent: 'claude', name: null, cpu: 7, memory: 400 * MB }]
}
const withTeammate: MemorySnapshot = { ...ownerOnly, teammates: [mate] }

const ctx = {
  tabsByWorktree: {},
  ptyIdsByTabId: {},
  workspaceSessionReady: true,
  repoDisplayNameById: new Map<string, string>(),
  repoConnectionIdById: new Map<string, string | null>(),
  repoRuntimeHostIdById: new Map<string, string>()
}

it('adds a Teammates segment and changes none of the owner’s', () => {
  const before = splitSnapshotByOwner(ownerOnly, [], none)
  expect(before).toEqual({
    orca: { memory: 900 * MB },
    agents: { memory: 300 * MB },
    yourProcesses: { memory: 500 * MB }
  })
  expect(splitSnapshotByOwner(withTeammate, [], none)).toEqual({
    ...before,
    teammates: { memory: 700 * MB }
  })
})

it('keeps the owner’s rows as they were while a teammate’s usage is sampled', () => {
  expect(JSON.stringify(mergeSnapshotAndSessions(withTeammate, [], ctx))).toBe(
    JSON.stringify(mergeSnapshotAndSessions(ownerOnly, [], ctx))
  )
})

it('maps teammates to unplaced rows whose terminals always require kill confirmation', () => {
  const t: Translate = (_key, fallback) => fallback
  const labeledMate: TeammateMemory = {
    ...mate,
    sessions: [
      { ...mate.sessions[0], label: 'Build' },
      { sessionId: 'teammate-terminal:2', paneKey: null, pid: 10, cpu: 0, memory: 0 }
    ]
  }
  const chatlessMate: TeammateMemory = {
    teammateId: 'usr_other',
    name: 'Other',
    cpu: 1,
    memory: 100 * MB,
    history: [],
    sessions: [
      { sessionId: 'teammate-terminal:3', paneKey: null, pid: 11, cpu: 1, memory: 100 * MB }
    ]
  }

  const [mateRow, otherRow] = teammateResourceRows([labeledMate, chatlessMate], t)
  expect(mateRow).toEqual({
    worktreeId: 'teammate:usr_mate',
    worktreeName: 'Mate',
    repoId: '',
    repoName: '',
    cpu: 12,
    memory: 700 * MB,
    history: [],
    hasLocalSamples: true,
    isRemote: false,
    unplaced: true,
    browsers: [],
    teammate: { name: 'Mate' },
    chats: mate.chats,
    sessions: [
      {
        sessionId: 'teammate-terminal:1',
        paneKey: null,
        pid: 9,
        label: 'Build',
        bound: true,
        agentOwnership: 'unknown',
        tabId: null,
        cpu: 5,
        memory: 300 * MB,
        hasLocalSamples: true,
        teammateName: 'Mate'
      },
      {
        sessionId: 'teammate-terminal:2',
        paneKey: null,
        pid: 10,
        label: 'Terminal',
        bound: true,
        agentOwnership: 'unknown',
        tabId: null,
        cpu: 0,
        memory: 0,
        hasLocalSamples: true,
        teammateName: 'Mate'
      }
    ]
  })
  expect(otherRow).not.toHaveProperty('chats')
  for (const session of [...mateRow.sessions, ...otherRow.sessions]) {
    expect(requiresKillConfirmation(session)).toBe(true)
  }
})

function makeSnapshot(overrides: Partial<MemorySnapshot> = {}): MemorySnapshot {
  return {
    app: {
      cpu: 1,
      memory: 1_500_000_000,
      main: { cpu: 0.4, memory: 500_000_000 },
      renderer: { cpu: 0.5, memory: 800_000_000 },
      other: { cpu: 0.1, memory: 200_000_000 },
      history: []
    },
    worktrees: [],
    host: {
      totalMemory: 32_000_000_000,
      freeMemory: 8_000_000_000,
      availableMemory: 12_000_000_000,
      availableMemorySource: 'free-memory',
      usedMemory: 20_000_000_000,
      memoryUsagePercent: 62.5,
      cpuCoreCount: 10,
      loadAverage1m: 1.5
    },
    processMemoryMetric: 'footprint',
    totalCpu: 1,
    totalMemory: 1_500_000_000,
    collectedAt: 1,
    ...overrides
  }
}

describe('splitSnapshotByOwner browser attribution', () => {
  it('omits browsers when browserProcesses is absent or zero', () => {
    const withoutBrowsers = splitSnapshotByOwner(makeSnapshot(), [], new Set())
    expect(withoutBrowsers.browsers).toBeUndefined()
    expect(withoutBrowsers.orca.memory).toBe(1_500_000_000)

    const zeroBrowsers = splitSnapshotByOwner(
      makeSnapshot({ browserProcesses: { cpu: 0, memory: 0 } }),
      [],
      new Set()
    )
    expect(zeroBrowsers.browsers).toBeUndefined()
  })

  it('attributes browserProcesses to browsers without counting them under orca or agents', () => {
    const split = splitSnapshotByOwner(
      makeSnapshot({
        browserProcesses: { cpu: 4, memory: 3_600_000_000 },
        agentProcesses: { cpu: 2, memory: 2_000_000_000 }
      }),
      [],
      new Set()
    )
    expect(split).toEqual({
      orca: { memory: 1_500_000_000 },
      browsers: { memory: 3_600_000_000 },
      agents: { memory: 2_000_000_000 },
      yourProcesses: { memory: 0 }
    })
  })
})

it("finds a server's agent pane under the key this window mirrors its status to", () => {
  const leaf = '11111111-1111-4111-8111-111111111111'
  const serverKey = makePaneKey('tab-1', leaf)
  const mirroredKey = makePaneKey(toWebTerminalSurfaceTabId('tab-1'), leaf)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookup reads only presence and the program-row flag.
  const entry = { state: 'working', stateHistory: [] } as never
  useAppStore.setState((st) => ({
    agentStatusByPaneKey: st.agentStatusByPaneKey.replace([[mirroredKey, entry]])
  }))
  expect(readAgentPaneKeys(true).has(serverKey)).toBe(true)
  expect(readAgentPaneKeys().has(serverKey)).toBe(false)
})
