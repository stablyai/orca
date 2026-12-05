import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import type { OrchestrationWorkerServer } from '../environment-transport'
import {
  getRemoteRunLink,
  openRemoteRunLink,
  type RemoteRunLinkRow
} from '../../db/remote-owned/remote-run-links'
import { OrchestrationError } from '../../orchestration-error'
import { RemoteServerAnswerError } from '../federation-send-interrupt-capability'
import { reimportRemoteWorkerQueue } from './remote-owned-reimport'
import { remoteReplayFence } from './remote-owned-replay-fence'

const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_server',
  name: 'Server',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}
const DISPATCH = 'ctx_remote000001'

describe('worker-reimport asking a server for its queue again', () => {
  let home: OrchestrationDb
  let link: RemoteRunLinkRow

  beforeEach(() => {
    home = new OrchestrationDb(':memory:')
    const runId = home.createRun({
      objective: 'o',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    }).id
    link = openRemoteRunLink(home, runId, SERVER)
    home.db
      .prepare(
        `INSERT INTO remote_dispatches (dispatch_id, conversation_id, run_id, environment_id, task_id, status)
         VALUES (?, ?, ?, 'env_server', 'task_remote00001', 'dispatched')`
      )
      .run(DISPATCH, link.conversation_id, runId)
    home.db
      .prepare('UPDATE remote_run_links SET last_imported_sequence = 9 WHERE conversation_id = ?')
      .run(link.conversation_id)
  })
  afterEach(() => {
    home.close()
  })

  function reimport(answer: () => Promise<unknown>) {
    return reimportRemoteWorkerQueue(
      {
        getOrchestrationDb: () => home,
        resolveOrchestrationWorkerServer: async () => SERVER,
        callOrchestrationWorkerServer: vi.fn(answer),
        ensureOrchestrationPeerMailRelay: () => undefined
      },
      { dispatch: DISPATCH, from: 4 }
    )
  }
  const position = () => getRemoteRunLink(home, link.conversation_id)!.last_imported_sequence

  it('holds pulls of that server off its queue while the replay is asked for', async () => {
    const before = remoteReplayFence(SERVER.environmentId)
    let during: number | undefined
    await reimport(async () => {
      during = remoteReplayFence(SERVER.environmentId)
      return { replayed: 5 }
    })
    expect(during).not.toBe(before)
    // Moved again once it is done, so a pull sent during the replay imports nothing it brought.
    expect(remoteReplayFence(SERVER.environmentId)).not.toBe(during)
    expect(position()).toBe(4)
  })

  it('reads on from where it was when the server refuses the replay', async () => {
    await expect(
      reimport(async () => {
        throw new RemoteServerAnswerError('invalid_argument', 'not your queue')
      })
    ).rejects.toThrow('not your queue')
    expect(position()).toBe(9)
  })

  it('keeps the rewound position when the server never answered, as it may have sent them again', async () => {
    await expect(
      reimport(async () => {
        throw new OrchestrationError('runtime_timeout', 'no answer')
      })
    ).rejects.toThrow()
    expect(position()).toBe(4)
    await expect(reimport(async () => ({ unreadable: true }))).rejects.toThrow()
    expect(position()).toBe(4)
  })
})
