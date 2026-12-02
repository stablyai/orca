import { describe, expect, it } from 'vitest'
import type { WorkspaceAgentTaskGroups } from '../../../../../shared/agent-task-groups/agent-task-groups'
import { writeAgentTaskGroupsToHost } from './agent-task-group-host-write'

type Sent = { groups: unknown; finish: (ok: boolean) => void }

/** A host that stores each write when the test finishes it, in that order. */
function remoteHost() {
  const sent: Sent[] = []
  let stored: unknown = undefined
  const state = {
    updateWorktreeMeta: (_worktreeId: string, updates: { agentTaskGroups: unknown }) =>
      new Promise<{ ok: boolean }>((resolve) => {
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the writer only calls updateWorktreeMeta, which this stub provides.
  return { sent, getState: () => state as never, stored: () => stored }
}

function groupsNamed(...names: string[]): WorkspaceAgentTaskGroups {
  return {
    groups: names.map((name) => ({ id: name, name, createdAt: 0 })),
    groupIdByTabId: {}
  }
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('writeAgentTaskGroupsToHost', () => {
  it('ends on the latest set when an earlier write lands after a later one', async () => {
    const host = remoteHost()
    const moved = groupsNamed('kept')
    const edited = groupsNamed('kept', 'added')
    const migration = writeAgentTaskGroupsToHost(host.getState, 'repo::/w', moved)
    const edit = writeAgentTaskGroupsToHost(host.getState, 'repo::/w', edited)

    host.sent[1].finish(true)
    await flush()
    host.sent[0].finish(true)
    await expect(migration).resolves.toEqual({ ok: true })
    await flush()

    expect(host.stored()).toBe(moved)
    expect(host.sent).toHaveLength(3)
    host.sent[2].finish(true)
    await expect(edit).resolves.toEqual({ ok: true })
    expect(host.stored()).toBe(edited)
  })

  it("reports a failed resend to the latest set's caller instead of leaving the older set unnoticed", async () => {
    const host = remoteHost()
    const moved = groupsNamed('kept')
    const migration = writeAgentTaskGroupsToHost(host.getState, 'repo::/w', moved)
    const edit = writeAgentTaskGroupsToHost(host.getState, 'repo::/w', groupsNamed('kept', 'added'))

    host.sent[1].finish(true)
    await flush()
    host.sent[0].finish(true)
    await expect(migration).resolves.toEqual({ ok: true })
    await flush()

    host.sent[2].finish(false)
    await expect(edit).resolves.toEqual({ ok: false })
    expect(host.stored()).toBe(moved)
  })

  it('reports a resend that throws as a refusal', async () => {
    const host = remoteHost()
    let throwOnSend = false
    const getState = () => {
      if (throwOnSend) {
        throw new Error('disconnected')
      }
      return host.getState()
    }
    const migration = writeAgentTaskGroupsToHost(getState, 'repo::/w', groupsNamed('kept'))
    const edit = writeAgentTaskGroupsToHost(getState, 'repo::/w', groupsNamed('kept', 'added'))

    host.sent[1].finish(true)
    await flush()
    throwOnSend = true
    host.sent[0].finish(true)
    await migration

    await expect(edit).resolves.toEqual({ ok: false, error: 'disconnected' })
  })

  it('sends nothing more when writes land in order', async () => {
    const host = remoteHost()
    const first = writeAgentTaskGroupsToHost(host.getState, 'repo::/w', groupsNamed('a'))
    const second = writeAgentTaskGroupsToHost(host.getState, 'repo::/w', groupsNamed('a', 'b'))

    host.sent[0].finish(true)
    host.sent[1].finish(true)
    await Promise.all([first, second])

    expect(host.sent).toHaveLength(2)
  })

  it('does not send again a latest set the host refused', async () => {
    const host = remoteHost()
    const first = writeAgentTaskGroupsToHost(host.getState, 'repo::/w', groupsNamed('a'))
    const second = writeAgentTaskGroupsToHost(host.getState, 'repo::/w', groupsNamed('a', 'b'))

    host.sent[1].finish(false)
    host.sent[0].finish(true)
    await Promise.all([first, second])

    expect(host.sent).toHaveLength(2)
  })
})
