// A teammate's usage on this machine adds its own Teammates segment and leaves everything the owner
// saw before exactly as it was: the rows, the Orca / Agents / Other terminals split, and no segment
// at all when nothing is shared.
import { expect, it } from 'vitest'
import type {
  MemorySnapshot,
  TeammateMemory
} from '../../../../../../shared/diagnostics/process-stats-types'
import { mergeSnapshotAndSessions } from '../workspace-attribution/merge-snapshot-and-sessions'
import { splitSnapshotByOwner } from './resource-owner-split'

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
