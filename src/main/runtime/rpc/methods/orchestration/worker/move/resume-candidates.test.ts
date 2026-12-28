import { expect, it } from 'vitest'
import { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import {
  ensureDispatchLease,
  readDispatchLease,
  writeDispatchLease,
  writeServerLease
} from '../../../../../orchestration/db/federation/federation-lease-store'
import { emptyServerLease } from '../../../../../orchestration/federation/lease/federation-server-lease-step'
import { recordHostTaskRepo } from '../../../../../orchestration/db/hosts/host-repo-store'
import { resumeCandidates, type ResumeHost } from './resume-candidates'

it('keeps other destinations and only includes the source with its verified recreation fence', async () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const event = {
      kind: 'dispatch_lost' as const,
      taskId: 'task',
      dispatchId: 'dispatch',
      environmentId: 'pod'
    }
    const at = '2026-12-01T10:00:00.000Z'
    ensureDispatchLease(db, { ...event, kind: 'remote_owned' }, at)
    const lease = readDispatchLease(db, event.dispatchId)!
    const runtime: ResumeHost = {
      showRepo: async () => {
        throw new Error('no repo')
      },
      parts: {
        orchestration: {
          getOrchestrationDb: () => db,
          listOrchestrationWorkerServers: async () => [],
          callOrchestrationWorkerServer: async () => ({}),
          getFederationLeases: () => ({
            getDispatchLease: (id) => {
              const stored = readDispatchLease(db, id)
              return (
                stored && {
                  ...stored,
                  taskId: event.taskId,
                  runId: null,
                  environmentName: null,
                  conversationId: null,
                  worktreeId: null,
                  agent: null
                }
              )
            },
            list: () => ({ servers: [], dispatches: [] }),
            resolve: () => false,
            subscribe: () => () => {}
          }),
          pickWorkerTarget: async ({ exclude }) => ({
            ok: true,
            targets: ['pod', 'vm', 'other-pod'].filter((target) => !exclude.includes(target))
          })
        }
      }
    }
    const server = emptyServerLease('pod')
    writeServerLease(db, { ...server, hostIncarnation: 'boot-a' })
    writeDispatchLease(db, { ...lease, state: 'lost', hostIncarnation: 'boot-a' })
    expect(await resumeCandidates(runtime, event)).toEqual(['vm', 'other-pod'])

    writeServerLease(db, { ...server, hostIncarnation: 'boot-b' })
    expect(await resumeCandidates(runtime, event)).toEqual(['vm', 'other-pod'])

    writeDispatchLease(db, {
      ...lease,
      state: 'lost',
      reason: 'pool_pod_recreated',
      hostIncarnation: 'boot-b'
    })
    expect(await resumeCandidates(runtime, event)).toEqual(['pod', 'vm', 'other-pod'])

    writeServerLease(db, { ...server, hostIncarnation: 'boot-c' })
    expect(await resumeCandidates(runtime, event)).toEqual(['vm', 'other-pod'])
  } finally {
    db.close()
  }
})

it('offers every live host with the project, beyond placement, and drops hosts without it', async () => {
  const db = new OrchestrationDb(':memory:')
  try {
    recordHostTaskRepo(db, {
      taskId: 'task',
      environmentId: 'lost-vm',
      hostRepo: 'name:move-test',
      callerWorktree: null
    })
    const server = (environmentId: string) => ({
      environmentId,
      name: environmentId,
      peerFingerprint: 'fp'
    })
    const runtime: ResumeHost = {
      showRepo: async () => {
        throw new Error('no project')
      },
      parts: {
        orchestration: {
          getOrchestrationDb: () => db,
          listOrchestrationWorkerServers: async () => [
            server('lost-vm'),
            server('pod'),
            server('vm')
          ],
          callOrchestrationWorkerServer: async (environmentId: string) => {
            if (environmentId !== 'vm') {
              throw new Error('no project')
            }
            return {}
          },
          pickWorkerTarget: async () => ({ ok: true, targets: ['pod'] })
        }
      }
    }
    const event = {
      kind: 'dispatch_lost' as const,
      taskId: 'task',
      dispatchId: 'dispatch',
      environmentId: 'lost-vm'
    }
    expect(await resumeCandidates(runtime, event)).toEqual(['vm'])
  } finally {
    db.close()
  }
})
