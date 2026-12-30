import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { ClientWriteAnswer } from '../../../../src/shared/rpc-contract/client-writes/client-write-params'
import {
  readClientWriteAnswer,
  rememberClientWrite
} from '../../../../src/main/runtime/rpc/methods/client-writes/client-write-answers'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { sendRememberedWrite } from './remembered-write'
import { markRpcDeliveryUnknown } from './rpc-delivery-ambiguity'

const threadProfile = vi.hoisted(() => ({ root: '' }))
vi.mock('../../../../src/main/bots/core/profile-state-root', () => ({
  profileStateRoot: () => {
    if (!threadProfile.root) {
      throw new Error('Missing test thread profile')
    }
    return threadProfile.root
  }
}))
vi.mock('../../new-workspace/launcher/start-launcher-thread', () => ({
  startLauncherThread: async (thread: { worktreeId: string; name: string }) => ({
    kind: 'started',
    promptSent: false,
    thread: { worktreeId: thread.worktreeId, name: thread.name }
  })
}))

const METHOD = 'github.createIssue'
const issue = { ok: true, number: 28 }

/** A phone that loses the reply while the write still runs, against the host's real memory. */
function loseReply(restarts: boolean) {
  const lost = markRpcDeliveryUnknown(new Error('Connection interrupted'))
  let runs = 0
  let finish = () => {}
  const written = new Promise<void>((resolve) => {
    finish = resolve
  })
  let host = { runtime: {}, pairedDeviceId: 'phone' }
  let writeId = ''
  const client = {
    ...createFakeRpcClient(),
    sendRequest: async () => {
      const answer = readClientWriteAnswer(METHOD, writeId, host)
      finish()
      return answer
        ? rpcSuccess('ask', await answer)
        : { id: 'ask', ok: false as const, error: { code: 'unknown_write', message: 'Unknown' } }
    }
  }
  const reply = sendRememberedWrite(client, { method: METHOD }, async (_host, clientWriteId) => {
    writeId = clientWriteId
    void rememberClientWrite(METHOD, clientWriteId, host, async () => {
      runs += 1
      await written
      return issue
    })
    if (restarts) {
      host = { runtime: {}, pairedDeviceId: 'phone' }
    }
    throw lost
  })
  return { lost, reply, runs: () => runs }
}

it('gives a lost reply the answer of the write that is still running', async () => {
  const write = loseReply(false)
  await expect(write.reply).resolves.toMatchObject({
    reply: { ok: true, result: issue },
    recovered: true
  })
  expect(write.runs()).toBe(1)
})

it('never writes again when a restarted host no longer knows', async () => {
  const write = loseReply(true)
  await expect(write.reply).rejects.toBe(write.lost)
  expect(write.runs()).toBe(1)
})

it('starts No Project in the one folder the host created before losing its reply', async () => {
  const { createThreadWorkspace } =
    await import('../../../../src/main/runtime/repositories/thread-home')
  const { startThreadWithoutProject } =
    await import('../../new-workspace/creation/thread-without-project')
  const root = await mkdtemp(join(tmpdir(), 'mobile-no-project-'))
  threadProfile.root = root
  try {
    const group = { id: 'thread-home-test', createdFrom: 'thread-home', parentPath: null }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: allocation reads this one existing group and never needs the rest of the store.
    const store = { getProjectGroups: () => [group] } as never
    const method = 'folderWorkspace.create'
    const host = { runtime: {}, pairedDeviceId: 'phone' }
    let dropReply = true
    const client = {
      ...createFakeRpcClient(),
      sendRequest: async (rpcMethod: string, params?: unknown) => {
        if (rpcMethod === 'clientWrite.answer') {
          const lookup = ClientWriteAnswer.parse(params)
          return rpcSuccess(
            'lookup',
            await readClientWriteAnswer(lookup.method, lookup.clientWriteId, host)
          )
        }
        const writeId =
          typeof params === 'object' &&
          params !== null &&
          'clientWriteId' in params &&
          typeof params.clientWriteId === 'string'
            ? params.clientWriteId
            : undefined
        if (rpcMethod !== method) {
          throw new Error(`Unexpected request: ${rpcMethod}`)
        }
        const created = await rememberClientWrite(method, writeId, host, () =>
          createThreadWorkspace(store, async ({ workspaceId, projectGroupId, folderPath }) => ({
            folderWorkspace: {
              id: workspaceId,
              projectGroupId,
              folderPath,
              name: 'New thread',
              linkedTask: null,
              comment: '',
              isArchived: false,
              isUnread: false,
              isPinned: false,
              sortOrder: 0,
              lastActivityAt: 0,
              createdAt: 0,
              updatedAt: 0
            }
          }))
        )
        if (dropReply) {
          dropReply = false
          throw markRpcDeliveryUnknown(new Error('Connection interrupted'))
        }
        return rpcSuccess('created', created)
      }
    }
    const start = () =>
      startThreadWithoutProject({
        client,
        hostId: 'host',
        agent: null,
        prompt: '',
        hostSettings: null
      })
    const first = await start()
    const result = 'error' in first ? await start() : first
    const folders = await readdir(join(root, 'threads'))
    expect(folders).toHaveLength(1)
    expect(result).toEqual({ worktreeId: `folder:${folders[0]}`, name: 'New thread' })
  } finally {
    threadProfile.root = ''
    await rm(root, { recursive: true, force: true })
  }
})
