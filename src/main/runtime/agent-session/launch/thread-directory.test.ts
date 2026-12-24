import { invalidateThreadDirectory } from './thread-directory-generation'
import { verifySealedDirectory } from './agent-session-launch-directory'
import { admitStructuredAgentSessionSend } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-send-admission'
import { mkdtemp, rename, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import {
  assertThreadDirectory,
  identifyThreadDirectory,
  reserveThreadSwitch,
  releaseThreadSwitch
} from './thread-directory'
import { prepareThreadGoalAgent } from '../../../native-chat/agent-session-wire/operations/structured-agent-session-thread-goal'

it('blocks delivery and active goals while switching and after the directory at the same path is replaced', async () => {
  const root = await mkdtemp(join(tmpdir(), 'thread-location-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'project')
  await mkdir(path)
  const record = agentSessionRecordFixture({
    sessionId: 'new-thread',
    threadDirectory: await identifyThreadDirectory(path)
  })
  let current = path
  await assertThreadDirectory(record, async () => current)
  const context = {
    deps: { store: { getRecord: () => record }, resolveWorkspacePath: async () => current }
  }
  const params = {
    envelope: {
      sessionId: 'new-thread',
      clientOperationId: 'operation',
      expectedRuntimeFence: 1,
      payloadFingerprint: 'goal'
    },
    change: { kind: 'set' as const, objective: 'write docs' }
  }
  type Admission = Parameters<typeof admitStructuredAgentSessionSend>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: denial must precede journal or provider access.
  const turn = {
    sessionId: record.sessionId,
    agent: 'codex',
    agents: { definition: () => undefined }
  } as unknown as Admission[1]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the actual record and workspace resolver participate.
  const sendContext = { ...context, sessions: new Map() } as unknown as Admission[0]
  const goal = () => prepareThreadGoalAgent(sendContext, params, 'codex')
  const send = () =>
    admitStructuredAgentSessionSend(sendContext, turn, {
      envelope: { clientOperationId: 'send' },
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'keep draft' }] }
    })
  reserveThreadSwitch(record.sessionId, 'op')
  try {
    await expect(assertThreadDirectory(record, async () => current)).rejects.toThrow(
      'execution_owner_reconciling'
    )
    await expect(send()).rejects.toThrow('execution_owner_reconciling')
    await expect(goal()).rejects.toThrow('execution_owner_reconciling')
  } finally {
    releaseThreadSwitch(record.sessionId, 'op')
  }
  const seal = Promise.withResolvers<void>()
  const deps = { ...context.deps, store: { pinLaunchDirectory: async () => record } }
  const launch = seal.promise.then(() => verifySealedDirectory(record, record, deps, path))
  // 解析器已选中 A，等待返回时工作区改绑 B。A 未被删除，单独 stat 不足以证明资格。
  for (const deliver of [send, goal]) {
    const selected = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    context.deps.resolveWorkspacePath = async () => {
      const captured = current
      selected.resolve()
      await release.promise
      return captured
    }
    const pending = deliver()
    await selected.promise
    current = root
    invalidateThreadDirectory(record.location.workspaceId)
    release.resolve()
    await expect(pending).rejects.toThrow('execution_owner_reconciling')
    current = path
  }
  context.deps.resolveWorkspacePath = async () => current
  current = root
  await expect(verifySealedDirectory(record, record, deps, path)).rejects.toThrow()
  await expect(send()).rejects.toThrow('execution_owner_reconciling')
  await expect(goal()).rejects.toThrow('execution_owner_reconciling')
  current = path
  await rename(path, join(root, 'old'))
  await mkdir(path)
  seal.resolve()
  await expect(launch).rejects.toThrow()
  await expect(send()).rejects.toThrow('execution_owner_reconciling')
  await expect(assertThreadDirectory(record, async () => current)).rejects.toThrow(
    'execution_owner_reconciling'
  )
  await expect(goal()).rejects.toThrow('execution_owner_reconciling')
})
