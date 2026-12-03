import { describe, expect, it } from 'vitest'
import type { WorkspaceAgentTaskGroups } from '../../../../../shared/agent-task-groups/agent-task-groups'
import {
  agentTaskGroupWriteInFlight,
  pendingAgentTaskGroups,
  writeAgentTaskGroupsToHost,
  type AgentTaskGroupWriteStore
} from './agent-task-group-host-write'

type Sent = { groups: unknown; finish: (ok: boolean) => void }

/** A host that stores each write when the test finishes it, in that order. */
function remoteHost() {
  const sent: Sent[] = []
  const shownOnRow: unknown[] = []
  let stored: unknown = undefined
  let throwOnSend = false
  const state = {
    updateWorktreeMeta: (_worktreeId: string, updates: { agentTaskGroups: unknown }) => {
      if (throwOnSend) {
        throw new Error('disconnected')
      }
      return new Promise<{ ok: boolean }>((resolve) => {
        sent.push({
          groups: updates.agentTaskGroups,
          finish: (ok) => {
            if (ok) {
              stored = updates.agentTaskGroups
            }
            resolve({ ok })
          }
        })
      })
    }
  }
  const store: AgentTaskGroupWriteStore = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the writer only calls updateWorktreeMeta, which this stub provides.
    getState: () => state as never,
    setState: (update) => shownOnRow.push(update)
  }
  return {
    sent,
    store,
    shownOnRow,
    stored: () => stored,
    throwOnNextSend: () => {
      throwOnSend = true
    }
  }
}

function groupsNamed(...names: string[]): WorkspaceAgentTaskGroups {
  return {
    groups: names.map((name) => ({ id: name, name, createdAt: 0 })),
    groupIdByTabId: {}
  }
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('writeAgentTaskGroupsToHost', () => {
  it('sends a set made during a write only once that write settles, so the host ends on it', async () => {
    const host = remoteHost()
    const edited = groupsNamed('kept', 'added')
    const first = writeAgentTaskGroupsToHost(host.store, 'repo::/a', groupsNamed('kept'))
    const second = writeAgentTaskGroupsToHost(host.store, 'repo::/a', edited)

    // The second set shows on the row at once but is not sent alongside the first.
    expect(host.sent).toHaveLength(1)
    expect(host.shownOnRow).toHaveLength(1)
    host.sent[0].finish(true)
    await expect(first).resolves.toEqual({ ok: true })
    await flush()

    expect(host.sent).toHaveLength(2)
    expect(host.sent[1].groups).toBe(edited)
    host.sent[1].finish(true)
    await expect(second).resolves.toEqual({ ok: true })
    expect(host.stored()).toBe(edited)
    expect(agentTaskGroupWriteInFlight('repo::/a')).toBe(false)
  })

  it('sends only the newest of the sets made during a write, and answers each of their callers', async () => {
    const host = remoteHost()
    const newest = groupsNamed('a', 'b', 'c')
    const first = writeAgentTaskGroupsToHost(host.store, 'repo::/b', groupsNamed('a'))
    const second = writeAgentTaskGroupsToHost(host.store, 'repo::/b', groupsNamed('a', 'b'))
    const third = writeAgentTaskGroupsToHost(host.store, 'repo::/b', newest)

    host.sent[0].finish(true)
    await first
    await flush()
    expect(host.sent.map((write) => write.groups)).toEqual([groupsNamed('a'), newest])
    host.sent[1].finish(false)

    await expect(second).resolves.toEqual({ ok: false })
    await expect(third).resolves.toEqual({ ok: false })
    expect(host.stored()).toEqual(groupsNamed('a'))
  })

  it('still sends the newer set when the write before it is refused', async () => {
    const host = remoteHost()
    const edited = groupsNamed('kept', 'added')
    const first = writeAgentTaskGroupsToHost(host.store, 'repo::/c', groupsNamed('kept'))
    const second = writeAgentTaskGroupsToHost(host.store, 'repo::/c', edited)

    host.sent[0].finish(false)
    await expect(first).resolves.toEqual({ ok: false })
    await flush()
    host.sent[1].finish(true)

    await expect(second).resolves.toEqual({ ok: true })
    expect(host.stored()).toBe(edited)
  })

  it('answers a send that throws as a refusal and lets the next workspace write start', async () => {
    const host = remoteHost()
    const first = writeAgentTaskGroupsToHost(host.store, 'repo::/d', groupsNamed('kept'))
    const second = writeAgentTaskGroupsToHost(host.store, 'repo::/d', groupsNamed('kept', 'added'))

    host.throwOnNextSend()
    host.sent[0].finish(true)
    await first

    await expect(second).resolves.toEqual({ ok: false, error: 'disconnected' })
    expect(agentTaskGroupWriteInFlight('repo::/d')).toBe(false)
  })

  it('reports the newest set sent or queued while a write is pending', async () => {
    const host = remoteHost()
    const newest = groupsNamed('a', 'b')
    expect(pendingAgentTaskGroups('repo::/g')).toBeUndefined()
    const first = writeAgentTaskGroupsToHost(host.store, 'repo::/g', groupsNamed('a'))
    const second = writeAgentTaskGroupsToHost(host.store, 'repo::/g', newest)
    expect(pendingAgentTaskGroups('repo::/g')).toEqual({ groups: newest })

    host.sent[0].finish(true)
    await first
    await flush()
    host.sent[1].finish(true)
    await second
    expect(pendingAgentTaskGroups('repo::/g')).toBeUndefined()
  })

  it('sends writes to different workspaces side by side', async () => {
    const host = remoteHost()
    const one = writeAgentTaskGroupsToHost(host.store, 'repo::/e', groupsNamed('a'))
    const other = writeAgentTaskGroupsToHost(host.store, 'repo::/f', groupsNamed('b'))

    expect(host.sent).toHaveLength(2)
    host.sent[1].finish(true)
    host.sent[0].finish(true)
    await Promise.all([one, other])
    expect(host.shownOnRow).toHaveLength(0)
  })
})
