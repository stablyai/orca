import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionSubscribeEvent } from '../../../../shared/agent-session/agent-session-wire'
import { codexProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { CodexAppServerConnectionHandlers } from '../../../codex/app-server/codex-app-server-connection-types'
import { CodexStructuredSessionAdapter } from '../../../codex/structured/session-lifecycle/codex-structured-session-adapter'
import { createTrackedJournalOpener } from '../../agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { testEventSinkLogging } from '../host/testing/structured-agent-session-logger.test-fixture'
import { createDeferredStructuredAgentSessionEventSink } from '../journal-ingress/structured-agent-session-event-sink'
import { AgentSessionSubscribers } from '../publication/subscribers/structured-agent-session-subscribers'
import { agentSessionRecordFixture } from '../../testing/agent-session-record-test-fixture'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionRecordStore
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import {
  createStructuredAgentSessionCommandReads,
  watchCommandInvalidations
} from './structured-agent-session-command-reads'

const WORKSPACE = '/tmp/codex-skills-workspace'

function readForceReload(params: unknown): boolean | undefined {
  return typeof params === 'object' &&
    params !== null &&
    'forceReload' in params &&
    typeof params.forceReload === 'boolean'
    ? params.forceReload
    : undefined
}

function skillsReply(skills: readonly { name: string; path: string }[]) {
  return {
    data: [{ cwd: WORKSPACE, skills: skills.map((s) => ({ ...s, enabled: true })) }]
  }
}

describe('createStructuredAgentSessionCommandReads settled refresh and scope guards', () => {
  const journals = createTrackedJournalOpener({ legacyInputs: true })
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-command-reads-'))
  })

  afterEach(async () => {
    vi.useRealTimers()
    await journals.closeAll()
    await closeTestAgentSessionRecordStores()
    await rm(root, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('notifies timed-out same-row pickers once settled and drops fallback rows when session scope changes mid-read', async () => {
    const sameRowSkills = [{ name: 'same-skill', path: '/skills/same/SKILL.md' }]
    let heldSameRow: PromiseWithResolvers<unknown> | null = null
    let handlers: CodexAppServerConnectionHandlers = {}
    const listCalls: { forceReload?: boolean }[] = []
    const atRestCodex = [{ name: 'codex-at-rest', kind: 'skill' as const, path: '/codex/SKILL.md' }]
    const atRestClaude = [
      { name: 'claude-at-rest', kind: 'skill' as const, path: '/claude/SKILL.md' }
    ]
    let heldAtRest: PromiseWithResolvers<typeof atRestCodex> | null = null

    const sid = 's-same-row-scope'
    let activeRecord = agentSessionRecordFixture({ sessionId: sid, provider: 'codex' })
    const store = await openTestAgentSessionRecordStore(join(root, 'store'))
    vi.spyOn(store, 'getRecord').mockImplementation((id) => (id === sid ? activeRecord : null))

    const adapter = new CodexStructuredSessionAdapter({
      atRestCommands: {
        read: (r) => (r.provider === 'claude' ? atRestClaude : atRestCodex),
        settled: async (r) => {
          if (heldAtRest) {
            const d = heldAtRest
            heldAtRest = null
            return await d.promise
          }
          return r.provider === 'claude' ? atRestClaude : atRestCodex
        },
        snapshot: (r) => ({
          commands: r.provider === 'claude' ? atRestClaude : atRestCodex,
          commandsPending: false
        }),
        onChange: () => () => {}
      },
      resolveLaunch: async ({ identity }) => ({
        command: 'codex',
        args: ['app-server'],
        cwd: WORKSPACE,
        commandEnv: {},
        location: { kind: 'local' as const, executionHostId: 'local' as const, wslDistro: null },
        codexHome: '/tmp/codex-home',
        resumeThreadId: null,
        sessionKey: identity.sessionId
      }),
      openConnection: async (_launch, h = {}) => {
        handlers = h
        return {
          pid: 1,
          closed: false,
          request: async (method, params) => {
            if (method === 'initialize') {
              return { userAgent: 'stub-codex' }
            }
            if (method === 'thread/start' || method === 'thread/resume') {
              return {
                thread: { id: 'thread-same-row', turns: [] },
                model: 'gpt-5-codex',
                approvalPolicy: 'on-request'
              }
            }
            if (method === 'skills/list') {
              listCalls.push({ forceReload: readForceReload(params) })
              if (heldSameRow) {
                const d = heldSameRow
                heldSameRow = null
                return await d.promise
              }
              return skillsReply(sameRowSkills)
            }
            return {}
          },
          notify: () => {},
          respond: () => true,
          respondWithError: () => {},
          close: async () => true
        }
      },
      readProcessStartTime: async () => 1,
      mintLinkId: () => 'link-same',
      mintAcquisitionGeneration: () => 'gen-same'
    })

    const journal = await journals.open({
      identity: {
        sessionId: sid,
        workspaceId: 'ws-1',
        hostId: 'local',
        agent: 'codex',
        providerHandle: codexProviderHandle('thread-same-row')
      },
      stateDirectory: join(root, sid)
    })
    const subscribers = new AgentSessionSubscribers({
      readCommands: (id, commandsOnRequest) => commandReads.read(id, commandsOnRequest)
    })
    const commandReads = createStructuredAgentSessionCommandReads(
      () => ({ adapter, store }),
      (id) => subscribers.republishCommands((candidate) => candidate === id)
    )
    const stopWatch = watchCommandInvalidations(
      adapter,
      () => store,
      (retired) => subscribers.republishCommands(retired)
    )

    const sink = createDeferredStructuredAgentSessionEventSink(testEventSinkLogging(sid))
    sink.bind({
      journal,
      fence: 1,
      publish: () => subscribers.publish(sid, journal, undefined, false)
    })
    const events: AgentSessionSubscribeEvent[] = []
    let stopSub = () => {}

    try {
      await adapter.acquire({
        identity: {
          sessionId: sid,
          workspaceId: 'ws-1',
          hostId: 'local',
          agent: 'codex',
          providerHandle: codexProviderHandle('thread-same-row')
        },
        fence: 1,
        spawnToken: 'spawn-same',
        events: sink.sink
      })
      await adapter.open({
        sessionId: sid,
        fence: 1,
        acquisitionGeneration: 'gen-same',
        signal: new AbortController().signal
      })
      await vi.waitFor(() => expect(adapter.readCommands(sid)).toBeDefined())

      stopSub = subscribers.open({
        id: 'sub-same-row',
        sessionId: sid,
        journal,
        fence: 1,
        commandsOnRequest: true,
        emit: (event) => {
          events.push(event)
        }
      })
      await vi.waitFor(() => expect(events.length).toBeGreaterThan(0))

      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
      heldSameRow = Promise.withResolvers()
      const deferredSame = heldSameRow
      handlers.onNotification?.('skills/changed', {})
      events.length = 0

      const slowRead = commandReads.settled(sid, true)
      await vi.advanceTimersByTimeAsync(3_000)
      const timedOutResult = await slowRead
      expect(timedOutResult.commandsPending).toBe(true)
      expect(timedOutResult.commands?.map((c) => c.name)).toContain('same-skill')

      // Resolving with identical rows emits commandsChanged: true so the picker clears pending immediately.
      deferredSame.resolve(skillsReply(sameRowSkills))
      await vi.waitFor(() =>
        expect(events.some((e) => e.type === 'batch' && e.commandsChanged === true)).toBe(true)
      )
      const settledSame = await commandReads.settled(sid, true)
      expect(settledSame.commandsPending).toBe(false)
      expect(listCalls).toHaveLength(2)

      // An incomplete response after timeout must not emit a settled notification.
      heldSameRow = Promise.withResolvers()
      const deferredErr = heldSameRow
      handlers.onNotification?.('skills/changed', {})
      events.length = 0
      const slowErrRead = commandReads.settled(sid, true)
      await vi.advanceTimersByTimeAsync(3_000)
      expect((await slowErrRead).commandsPending).toBe(true)
      events.length = 0
      deferredErr.resolve({
        data: [
          {
            cwd: WORKSPACE,
            skills: sameRowSkills.map((s) => ({ ...s, enabled: true })),
            errors: [{ path: '/skills/same/SKILL.md', message: 'EACCES' }]
          }
        ]
      })
      await Promise.resolve()
      await Promise.resolve()
      expect(events.some((e) => e.type === 'batch' && e.commandsChanged === true)).toBe(false)
      vi.useRealTimers()

      // Closing and switching provider mid-refresh re-reads the current record for at-rest fallback.
      heldSameRow = Promise.withResolvers()
      const deferredProviderSwitch = heldSameRow
      handlers.onNotification?.('skills/changed', {})
      const switchMidRefresh = commandReads.settled(sid, true)
      await vi.waitFor(() => expect(listCalls).toHaveLength(4))
      await adapter.closeSession(sid)
      activeRecord = agentSessionRecordFixture({ sessionId: sid, provider: 'claude' })
      deferredProviderSwitch.resolve(skillsReply(sameRowSkills))
      expect(await switchMidRefresh).toEqual({ commands: atRestClaude, commandsPending: false })

      // Switching provider/account while at-rest fallback is in flight discards the former scope's rows.
      heldAtRest = Promise.withResolvers()
      const deferredAtRest = heldAtRest
      const switchMidAtRest = commandReads.settled(sid, true)
      await vi.waitFor(() => expect(heldAtRest).toBeNull())
      activeRecord = agentSessionRecordFixture({ sessionId: sid, provider: 'codex' })
      deferredAtRest.resolve(atRestClaude)
      expect(await switchMidAtRest).toEqual({ commands: undefined, commandsPending: true })
    } finally {
      stopSub()
      stopWatch()
      await adapter.closeAll()
    }
  })
})
