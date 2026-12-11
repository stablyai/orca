import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { WorkspaceAgentTaskGroups } from '../../../../../../shared/agent-task-groups/agent-task-groups'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'

const writes = vi.hoisted((): { inFlight: Set<string>; savedAt: Map<string, number> } => ({
  inFlight: new Set(),
  savedAt: new Map()
}))
vi.mock('../../ui/agent-task-group-host-write', () => ({
  agentTaskGroupWriteInFlight: (key: string) => writes.inFlight.has(key),
  agentTaskGroupsSavedOnHostAt: (key: string) => writes.savedAt.get(key)
}))

const { preserveConcurrentAgentTaskGroups } = await import('./worktree-concurrent-task-groups')

const ID = 'repo-1::/work/app'
const set = (name: string): WorkspaceAgentTaskGroups => ({
  groups: [{ id: name, name, createdAt: 0 }],
  groupIdByTabId: {}
})
const row = (agentTaskGroups: WorkspaceAgentTaskGroups | undefined): Worktree =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the preservation reads only the id, host and task groups.
  ({ id: ID, repoId: 'repo-1', hostId: 'local', agentTaskGroups }) as unknown as Worktree
const anyHost = (): boolean => true
const groupsOf = (worktrees: Worktree[]): string[] =>
  worktrees[0].agentTaskGroups?.groups.map((group) => group.name) ?? []

describe('task groups across a listing in flight', () => {
  beforeEach(() => {
    writes.inFlight.clear()
    writes.savedAt.clear()
  })

  it('keeps groups saved after the listing request started', () => {
    const before = set('before')
    const listing = [row(before)]
    const merged = preserveConcurrentAgentTaskGroups(
      listing,
      [row(before)],
      [row(set('saved'))],
      'local',
      anyHost
    )
    expect(groupsOf(merged)).toEqual(['saved'])
  })

  it("applies the host's groups when nothing changed here since the request started", () => {
    const shown = set('shown')
    const started = [row(shown)]
    const merged = preserveConcurrentAgentTaskGroups(
      [row(set('from host'))],
      started,
      started,
      'local',
      anyHost
    )
    expect(groupsOf(merged)).toEqual(['from host'])
  })

  it('keeps groups the host saved after the shared listing began, though the snapshot was taken later', () => {
    const saved = set('saved')
    // A caller that joined the listing took its snapshot after the write had landed.
    const joined = [row(saved)]
    writes.savedAt.set(composeWorktreeHostIdentity('local', ID), 20)
    const merged = preserveConcurrentAgentTaskGroups(
      [row(set('older'))],
      joined,
      joined,
      'local',
      anyHost,
      10
    )
    expect(groupsOf(merged)).toEqual(['saved'])
  })

  it('applies the host groups from a listing that began after the last confirmed save', () => {
    const shown = set('shown')
    const started = [row(shown)]
    writes.savedAt.set(composeWorktreeHostIdentity('local', ID), 5)
    const merged = preserveConcurrentAgentTaskGroups(
      [row(set('from host'))],
      started,
      started,
      'local',
      anyHost,
      10
    )
    expect(groupsOf(merged)).toEqual(['from host'])
  })

  it('matches an SSH workspace listed through a paired runtime by its own host, as edits do', () => {
    const shown = set('saved over ssh')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the preservation reads only the id, host and task groups.
    const sshRow = { ...row(shown), hostId: 'ssh:box' } as unknown as Worktree
    writes.savedAt.set(composeWorktreeHostIdentity('ssh:box', ID), 20)
    const merged = preserveConcurrentAgentTaskGroups(
      [row(set('older'))],
      [sshRow],
      [sshRow],
      'runtime:env-1',
      anyHost,
      10
    )
    expect(groupsOf(merged)).toEqual(['saved over ssh'])
  })

  it('keeps the shown groups while a write to the workspace is pending', () => {
    const shown = set('pending')
    const started = [row(shown)]
    writes.inFlight.add(composeWorktreeHostIdentity('local', ID))
    const merged = preserveConcurrentAgentTaskGroups(
      [row(set('older'))],
      started,
      started,
      'local',
      anyHost
    )
    expect(groupsOf(merged)).toEqual(['pending'])
  })
})
