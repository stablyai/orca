import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as appServer from '../../../../codex/app-server/codex-app-server-session'
import { copyCodexConversation } from '../../../../codex/codex-conversation-copy'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../../../shared/agent-session/journal/agent-session-journal-identity'
import { agentJournalItemKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { acpStructuredAgentDefinition } from '../../../../acp/session/acp-structured-agent-definitions'
import { antigravityHostAccountHome } from '../../../../antigravity/acp/antigravity-host-acp'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../../antigravity/acp/antigravity-acp-launch-spec'
import { resolveStructuredAgentSessionForkIntent } from '../../acquisition/structured-agent-session-fork-intent'
import { StructuredAgentRegistry } from '../../providers/structured-agent-registry'
import { claudeAndCodexDeclared } from '../../providers/testing/structured-agent-session-adapter-router.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestAttachParams,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'

const gate = vi.hoisted(() => ({ released: true }))
vi.mock(
  '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => gate.released })
)

const claudeHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const
const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  gate.released = true
  vi.restoreAllMocks()
  await rig?.dispose()
  rig = undefined
})

async function createRig(
  overrides: Parameters<typeof createQueuedMessageTestRig>[0] = {}
): Promise<QueuedMessageTestRig> {
  const { hostDeps, ...rest } = overrides
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    ...rest,
    hostDeps: {
      isProviderSwitchReleased: () => gate.released,
      resolveSwitchAccountHome: async (agent) => (agent === 'codex' ? codexHome : claudeHome),
      resolveWorkspacePath: async () => '/tmp',
      ...hostDeps
    }
  })
  return rig
}

function headNativeId(current: QueuedMessageTestRig): string {
  return current.store.requireWritableRecord(SESSION).providerHandleChain.at(-1)!.handle.nativeId
}

async function appendReply<Reply extends AgentJournalItemIdentity>(
  current: QueuedMessageTestRig,
  reply: Reply,
  text: string
): Promise<Reply> {
  current
    .providerEvents()
    .appendItem(
      reply,
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await current.host.flushStreamedEvents(SESSION)
  return reply
}

function codexReply(current: QueuedMessageTestRig, turnId: string, text: string) {
  const reply = { provider: 'codex', threadId: headNativeId(current), turnId, ordinal: 1 } as const
  return appendReply(current, reply, text)
}

function forkIntent(current: QueuedMessageTestRig, sessionId: string, throughItemId: string) {
  const record = current.store.requireWritableRecord(SESSION)
  return resolveStructuredAgentSessionForkIntent({
    host: current.host,
    agent: record.provider,
    location: record.location,
    forkFrom: { sessionId, throughItemId },
    envelope: { sessionId: randomUUID(), clientOperationId: hostTestOperationId() }
  })
}

async function openFork(
  current: QueuedMessageTestRig,
  intent: Awaited<ReturnType<typeof forkIntent>>
): Promise<string> {
  const attach = hostTestAttachParams(null, { providerHandle: undefined, ...intent })
  expect(await current.host.attach(QUEUED_RIG_CALLER, attach)).toMatchObject({ ok: true })
  return JSON.stringify(
    await current.host.history({ sessionId: intent.envelope.sessionId, direction: 'tail' })
  )
}

describe('forking a reply across an in-chat provider switch', () => {
  it('copies the older ACP reply through its boundary and keeps native copying for the Codex reply', async () => {
    const baseAgents = claudeAndCodexDeclared()
    const agents = new StructuredAgentRegistry([
      ...baseAgents.registrations(),
      {
        definition: acpStructuredAgentDefinition(ANTIGRAVITY_LAUNCH_SPEC),
        adapter: baseAgents.registration('codex')!.adapter
      }
    ])
    const current = await createRig({
      attach: {
        agent: 'antigravity',
        provider: 'antigravity',
        providerHandle: undefined,
        accountHome: antigravityHostAccountHome('/private-fixture/agy')
      },
      hostDeps: { agents },
      wrapAdapter: (adapter) => ({
        ...adapter,
        copyConversation: async ({ checkpoint }) => {
          if (!checkpoint?.turnId) {
            throw new Error('Codex cannot read the Antigravity reply')
          }
          return { sessionId: 'fixture-native-fork' }
        }
      })
    })
    const first = await current.workingSend()
    const older = await appendReply(
      current,
      { provider: 'legacy', agent: 'antigravity', sessionId: THREAD, recordId: 'older' },
      'ANTIGRAVITY_REPLY'
    )
    await current.settleAccepted(first, 'first')

    const second = await current.workingSend({ targetSelection: { agent: 'codex' } })
    expect(current.store.requireWritableRecord(SESSION).provider).toBe('codex')
    const newer = await codexReply(current, 'second', 'CODEX_REPLY')
    await current.settleAccepted(second, 'second')

    const copiedOld = await forkIntent(current, SESSION, agentJournalItemKey(older))
    expect(copiedOld.adopt).toBeUndefined()
    const child = await openFork(current, copiedOld)
    const original = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    expect(child).toContain('ANTIGRAVITY_REPLY')
    expect(child).not.toContain('CODEX_REPLY')
    expect(JSON.stringify(original)).toContain('CODEX_REPLY')
    const copiedNew = await forkIntent(current, SESSION, agentJournalItemKey(newer))
    expect(copiedNew.adopt?.providerHandle.nativeId).toBe('fixture-native-fork')
  })
})

const rollout = (home: string, id: string) =>
  join(home, 'sessions', '2026', '12', '08', `rollout-2026-12-08T10-00-00-${id}.jsonl`)

async function codexRigAfterAccountSwitch(launchedPath: string, historyPath = launchedPath) {
  const root = await mkdtemp(join(tmpdir(), 'orca-codex-fork-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const original = { variable: 'CODEX_HOME', path: join(root, 'original') }
  const launched = { variable: 'CODEX_HOME', path: join(root, launchedPath) }
  const history = join(root, historyPath)
  await mkdir(dirname(rollout(history, THREAD)), { recursive: true })
  await writeFile(
    rollout(history, THREAD),
    '{"type":"event_msg","payload":{"type":"task_started","turn_id":"latest"}}\n' +
      '{"type":"event_msg","payload":{"type":"task_complete","turn_id":"latest"}}\n'
  )
  // The simulated app server can only copy the rollout inside the home it was given.
  const startedHomes: string[] = []
  vi.spyOn(appServer, 'runCodexAppServerSession').mockImplementation(async ({ env }, run) => {
    const home = env?.CODEX_HOME
    if (!home) {
      throw new Error('Missing fork home')
    }
    startedHomes.push(home)
    return run({
      notify: () => {},
      request: async (method) => {
        if (method === 'thread/read') {
          return { thread: { id: THREAD, historyMode: 'legacy' } }
        }
        if (method !== 'thread/fork') {
          throw new Error(method)
        }
        const childId = randomUUID()
        await copyFile(rollout(home, THREAD), rollout(home, childId))
        return { thread: { id: childId } }
      }
    })
  })
  rig = await createQueuedMessageTestRig({
    hostDeps: { resolveWorkspacePath: async () => root },
    attach: { accountHome: original },
    restartable: true,
    acquiredAccountHome: () => launched,
    wrapAdapter: (adapter) => ({
      ...adapter,
      copyConversation: (input) =>
        copyCodexConversation(input, {
          resolveWorkspacePath: async () => root,
          resolveCommand: () => ({ command: process.execPath, prefixArgs: [] }),
          resolveLaunchArgs: () => []
        })
    })
  })
  const turn = await rig.workingSend()
  const reply = await codexReply(rig, 'latest', 'After switching accounts')
  await rig.settleAccepted(turn, 'latest')

  const fork = async (current: QueuedMessageTestRig) => {
    const intent = await forkIntent(current, SESSION, agentJournalItemKey(reply))
    const child = await openFork(current, intent)
    return {
      child,
      childHome: current.store.requireWritableRecord(intent.envelope.sessionId).accountHome
    }
  }
  return { rig, fork, original, launched, startedHomes }
}

it('opens a native Codex fork in the home that holds the latest reply after an account switch', async () => {
  const { rig, fork, original, launched, startedHomes } =
    await codexRigAfterAccountSwitch('launched')
  const { child, childHome } = await fork(rig)
  expect(child).toContain('After switching accounts')
  expect(childHome).toEqual(launched)
  expect(rig.store.requireWritableRecord(SESSION).accountHome).toEqual(original)
  expect(startedHomes).toEqual([launched.path])
})

it('forks from the founding home when the last account was removed or no longer has the reply', async () => {
  const { rig, fork, original, launched, startedHomes } = await codexRigAfterAccountSwitch(
    join('codex-accounts', 'last', 'home'),
    'original'
  )
  await mkdir(launched.path, { recursive: true })
  expect((await fork(rig)).childHome).toEqual(original)
  expect(startedHomes).toEqual([original.path])
  expect(await readdir(launched.path)).toEqual([])

  await writeFile(join(launched.path, '.orca-managed-home-linked'), 'last')
  const { child, childHome } = await fork(rig)
  expect(child).toContain('After switching accounts')
  expect(childHome).toEqual(original)
  expect(startedHomes).toEqual([original.path, launched.path, original.path])
})

it.each(['codex', 'claude'] as const)(
  'copies the journal into another workspace without inheriting the launching account or permissions for %s',
  async (agent) => {
    const home = agent === 'claude' ? claudeHome : codexHome
    rig = await createQueuedMessageTestRig({
      agent: agent === 'claude' ? agent : undefined,
      restartable: true,
      hostDeps: { resolveWorkspacePath: async () => tmpdir() },
      attach: {
        accountHome: home,
        options: { permissionMode: 'full-access', model: 'source-model' }
      },
      wrapAdapter: (adapter) => ({
        ...adapter,
        copyConversation: async () => {
          throw new Error('Unexpected native copy')
        }
      })
    })
    const current = rig
    const send = await current.workingSend()
    const reply =
      agent === 'claude'
        ? await appendReply(
            current,
            { provider: 'claude', sessionId: THREAD, uuid: 'latest' },
            'Search plan'
          )
        : await codexReply(current, 'latest', 'Search plan')
    await current.settleAccepted(send, 'latest')
    await current.host.close(SESSION, 'user-close')
    const intent = await resolveStructuredAgentSessionForkIntent({
      host: current.host,
      agent,
      location: {
        executionHostId: 'local',
        workspaceKind: 'git-worktree',
        workspaceId: 'workspace-2',
        wslDistro: null
      },
      forkFrom: {
        sessionId: SESSION,
        throughItemId: agentJournalItemKey(reply),
        continueFromWorkspaceId: 'workspace-1'
      },
      resolveDestinationHome: async () => ({
        variable: home.variable,
        path: '/private-fixture/destination'
      }),
      envelope: { sessionId: randomUUID(), clientOperationId: hostTestOperationId() }
    })
    expect(intent.agent).toBe(agent)
    expect(intent.options).toEqual({ permissionMode: 'ask' })
    expect(intent.accountHome).toEqual({
      variable: home.variable,
      path: '/private-fixture/destination'
    })
    expect(intent.launchArgs).toBeUndefined()
    expect(await openFork(current, intent)).toContain('Search plan')
    expect(current.store.requireWritableRecord(SESSION).location.workspaceId).toBe('workspace-1')
  }
)
