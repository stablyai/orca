import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { afterEach, expect, it } from 'vitest'
import { claudeProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { readTestJournalItems } from '../../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import { createTrackedJournalOpener } from '../../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { createDeferredStructuredAgentSessionEventSink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { testEventSinkLogging } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { ZcodeStructuredSessionAdapter } from './session-lifecycle/zcode-structured-session-adapter'

const SESSION = 'zcode-resume'
const CHILDREN = 17
const TOOLS_PER_CHILD = 100
const noop = () => {}
const journals = createTrackedJournalOpener({ legacyInputs: true })
const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
})

const childMessages = (childId: string) => ({
  messages: [
    {
      info: { role: 'assistant', messageId: `${childId}-m` },
      parts: Array.from({ length: TOOLS_PER_CHILD }, (_, index) => ({
        type: 'tool',
        callID: `${childId}-${index}`,
        tool: 'Read',
        state: { status: 'completed', input: {}, output: 'ok' }
      }))
    }
  ]
})

// STA-41602: more subagent rows than the startup limit ended the provider on every resume.
it('pauses the provider instead of failing the journal queue when a resume loads many subagents', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-zcode-reading-'))
  const failures: unknown[] = []
  const deferred = createDeferredStructuredAgentSessionEventSink({
    ...testEventSinkLogging(SESSION),
    onFailed: (error) => failures.push(error)
  })
  cleanups.push(async () => {
    deferred.close()
    await journals.closeAll()
    await rm(root, { recursive: true, force: true })
  })
  const loaded = Promise.withResolvers<void>()
  let readable = Promise.withResolvers<void>()
  readable.resolve()
  let pauses = 0
  let childReads = 0
  const reply = async (method: string): Promise<unknown> => {
    if (method === 'session/resume') {
      return { session: { sessionId: 'z1' } }
    }
    if (method === 'session/subagents') {
      const running = Array.from({ length: CHILDREN }, (_, index) => ({
        childSessionId: `child-${index}`,
        status: 'running'
      }))
      return { running }
    }
    if (method !== 'session/messages') {
      return {}
    }
    await readable.promise
    childReads += 1
    if (childReads === CHILDREN) {
      loaded.resolve()
    }
    return childMessages(`child-${childReads - 1}`)
  }
  const adapter = new ZcodeStructuredSessionAdapter({
    onLifecycle: noop,
    onChildWorkEvidence: noop,
    onDispatchSettledLate: noop,
    resolveEnvironment: async () => ({}),
    readProcessStartTime: async () => 1,
    resolveWorkspacePath: async () => root,
    resolveLaunch: async () => ({
      command: 'zcode',
      args: [],
      runtimeKind: 'standalone-cli',
      cwd: root,
      env: {},
      envToDelete: [],
      resumeSessionId: 'z1',
      forkedFromSessionId: null,
      readOnly: null,
      mcpServers: []
    }),
    openConnection: () => ({
      pid: 1,
      closed: false,
      spawned: Promise.resolve(),
      stderrTail: () => '',
      request: async (method: string) => JSON.parse(JSON.stringify(await reply(method))),
      notify: noop,
      respond: noop,
      respondWithError: noop,
      pauseReading: () => {
        pauses += 1
        readable = Promise.withResolvers<void>()
      },
      resumeReading: () => readable.resolve(),
      close: async () => true,
      forceClose: async () => true
    })
  })
  const acquired = await adapter.acquire({
    identity: {
      sessionId: SESSION,
      agent: 'zcode',
      workspaceId: 'w',
      hostId: 'local',
      providerHandle: null
    },
    fence: 1,
    spawnToken: 's',
    events: deferred.sink
  })
  await adapter.open({
    sessionId: SESSION,
    fence: 1,
    ...acquired,
    signal: new AbortController().signal
  })

  // The host attaches the journal only after open returns; all unpaused replies land first here.
  await setImmediate()
  expect(failures).toEqual([])
  expect(pauses).toBe(1)

  const journal = await journals.open({
    identity: {
      sessionId: SESSION,
      workspaceId: 'w',
      hostId: 'local',
      agent: 'claude',
      providerHandle: claudeProviderHandle('claude-session', null)
    },
    stateDirectory: root
  })
  deferred.bind({ journal, fence: 1, publish: noop })
  await loaded.promise
  await setImmediate()
  expect(await deferred.drained()).toEqual({ ok: true })
  expect(await readTestJournalItems(journal)).toHaveLength(CHILDREN * TOOLS_PER_CHILD)
})
