import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'
import { createRootDispatch } from '../db/root-dispatch-test-fixture'
import type { OrchestrationWorkerServer } from '../federation/environment-transport'
import { importRemoteOwnedItem } from '../db/remote-owned/remote-owned-import'
import { recordRemoteStart, reserveRemotePlacement } from '../db/remote-owned/remote-placements'
import { openRemoteRunLink, remoteServerPin } from '../db/remote-owned/remote-run-links'
import { hostSettings, writeHostSettings } from '../db/hosts/host-registry-store'
import { listWorkerTransfers } from '../db/worker-dispatch/worker-transfer-store'
import { peerCoordinatorCaller } from '../addressing/orchestration-caller-identity'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { eraseRpcMethods, type RpcContext } from '../../rpc/core'
import { ORCHESTRATION_WORKER_TRANSFER_METHODS } from '../../rpc/methods/orchestration/worker-transfer-methods'
import {
  SHARED_REF_PREFIX,
  transferLabel
} from '#shared/orchestration/transfer/worker-transfer-contract'
import { queueTransferHome, runTransferHomeRequest } from './worker-transfer-home-request'

const roots: string[] = []
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-remote-share-'))
  roots.push(dir)
  return dir
}
const userData = scratch()

vi.mock('#shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => userData })
}))
// A worker's worktree id is its Dispatch's here; each fake host maps it to its own clone.
vi.mock('../workers/attach/attached-start', async (original) => ({
  ...(await original<object>()),
  parentWorktreeId: (_db: unknown, dispatchId: string) => `wt-${dispatchId}`
}))
vi.mock('../federation/remote-owned/remote-owned-server-capability', () => ({
  serverSupports: async () => true
}))

const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com'
}
function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8' }).trim()
}

const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_test',
  name: 'test-server',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}
const open: OrchestrationDb[] = []

afterEach(() => {
  open.splice(0).forEach((db) => db.close())
  for (const dir of roots.splice(1)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** A source clone with one commit past main, and a target clone of main. */
function repos(): { source: string; target: string } {
  const root = scratch()
  git(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git')
  const source = join(root, 'source')
  git(root, 'clone', '-q', join(root, 'origin.git'), source)
  writeFileSync(join(source, 'a.txt'), 'base\n')
  git(source, 'add', '.')
  git(source, 'commit', '-qm', 'base')
  git(source, 'push', '-q', 'origin', 'HEAD:main')
  const target = join(root, 'target')
  git(root, 'clone', '-q', join(root, 'origin.git'), target)
  writeFileSync(join(source, 'b.txt'), 'remote work\n')
  git(source, 'add', '.')
  git(source, 'commit', '-qm', 'remote work')
  return { source, target }
}

it('a worker on a paired server shares its commits: the coordinator relays them to a worker of its own, and both list it', async () => {
  const { source, target } = repos()
  const home = new OrchestrationDb(':memory:')
  const server = new OrchestrationDb(':memory:')
  open.push(home, server)
  const runId = home.runs.createRun({
    objective: 'o',
    coordinatorHandle: 'term_coord',
    coordinatorPaneKey: null
  }).id
  const link = openRemoteRunLink(home, runId, SERVER)
  const settings = hostSettings(home, SERVER.environmentId, SERVER.peerFingerprint)
  writeHostSettings(
    home,
    SERVER.environmentId,
    { ...settings, trust: 'restricted' },
    SERVER.peerFingerprint
  )
  reserveRemotePlacement(home, {
    link,
    taskId: 'task_remote000001',
    requestKey: 'key',
    create: { spec: 'work' },
    creator: { kind: 'system' }
  })
  const peerRun = server.peerRuns.admitPeerRun({
    peerFingerprint: 'fp_home',
    peerRun: { runId, conversationId: link.conversation_id, label: 'home' }
  })
  server.tasks.createTask({ id: 'task_remote000001', spec: 'work', runId: peerRun.run_id })
  const worker = createRootDispatch(server, 'task_remote000001', 'term_worker').id
  recordRemoteStart(home, {
    conversationId: link.conversation_id,
    taskId: 'task_remote000001',
    dispatchId: worker,
    requestKey: 'key',
    peerRunId: peerRun.run_id
  })
  home.tasks.createTask({ id: 'task_review000001', spec: 'review', runId })
  const reviewer = createRootDispatch(home, 'task_review000001', 'term_reviewer').id

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the server's transfer steps read only these members.
  const serverRuntime = {
    parts: {
      orchestration: { getOrchestrationDb: () => server },
      catalog: { showManagedTerminalWorkspace: async () => ({ path: source }) },
      mail: { notifyMessageArrived: () => {} },
      host: { readMachineName: () => 'test-server' }
    }
  } as unknown as OrcaRuntimeService
  const serverMethods = eraseRpcMethods(ORCHESTRATION_WORKER_TRANSFER_METHODS)
  /** The server's own handlers, called as the coordinator's pairing for its Run. */
  const callServer = async (_env: string, method: string, params: unknown): Promise<unknown> => {
    const handler = serverMethods.find((m) => m.name === method)
    if (!handler) {
      throw new Error(`test-server has no ${method}`)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a paired caller's context; the handlers read only runtime and caller.
    const ctx = {
      runtime: serverRuntime,
      orchestrationCaller: peerCoordinatorCaller(peerRun)
    } as unknown as RpcContext
    return handler.handler(handler.params ? handler.params.parse(params) : params, ctx)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the coordinator's relay reads only these members.
  const homeRuntime = {
    parts: {
      orchestration: {
        getOrchestrationDb: () => home,
        resolveOrchestrationWorkerServer: async () => SERVER,
        callOrchestrationWorkerServer: callServer
      },
      catalog: { showManagedTerminalWorkspace: async () => ({ path: target }) },
      mail: { notifyMessageArrived: () => {} },
      host: { readMachineName: () => 'coordinator' }
    }
  } as unknown as OrcaRuntimeService

  const queued = queueTransferHome(
    serverRuntime,
    { orchestrationCaller: undefined },
    { kind: 'share', dispatch: worker, to: `dispatch:${reviewer}` }
  )
  expect(queued).toMatchObject({ queued: true })
  const items = server.db
    .prepare(
      `SELECT sequence, message_id AS messageId, kind, payload FROM federation_relay_items
       WHERE dispatch_id = ? AND direction = 'to_home' ORDER BY sequence`
    )
    .all(link.conversation_id)
  for (const row of items) {
    const item = {
      sequence: Number(row.sequence),
      messageId: String(row.messageId),
      kind: String(row.kind),
      payload: String(row.payload),
      conversationId: link.conversation_id
    }
    if (importRemoteOwnedItem(home, remoteServerPin(SERVER), item)) {
      await runTransferHomeRequest(homeRuntime, home, item)
    }
  }

  const failures = home.db
    .prepare(`SELECT body FROM messages WHERE type = 'escalation'`)
    .all()
    .map((row) => String(row.body))
  expect(failures).toEqual([])
  const ref = `${SHARED_REF_PREFIX}/${transferLabel(worker)}/1`
  expect(git(target, 'rev-parse', ref)).toBe(git(source, 'rev-parse', 'HEAD'))
  expect(git(target, 'show', `${ref}:b.txt`)).toBe('remote work')
  const [onCoordinator] = listWorkerTransfers(home, worker, 10)
  expect(onCoordinator).toMatchObject({
    fromDispatchId: worker,
    toDispatchId: reviewer,
    fromHost: 'test-server',
    commitCount: 1,
    ref
  })
  // The worker's own `transfers`, run where it works, lists the same transfer.
  expect(listWorkerTransfers(server, worker, 10)).toEqual([onCoordinator])
})
