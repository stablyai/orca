import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionSubscribeEvent } from '../../../../shared/agent-session/agent-session-wire'
import { codexProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { createTrackedJournalOpener } from '../../../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import {
  createStructuredAgentSessionCommandReads,
  watchCommandInvalidations
} from '../../../native-chat/agent-session-wire/options/structured-agent-session-command-reads'
import { AgentSessionSubscribers } from '../../../native-chat/agent-session-wire/publication/subscribers/structured-agent-session-subscribers'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { CodexAppServerUnsupportedError } from '../../app-server/codex-app-server-session'
import type { CodexAppServerConnectionHandlers } from '../../app-server/codex-app-server-connection-types'
import { CodexSharedServerPool } from '../../app-server/shared-servers/codex-shared-server-pool'
import { createDeferredStructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { testEventSinkLogging } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionRecordStore
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { CodexBackgroundTaskTracker } from '../background-work/codex-background-task-tracker'
import { CodexPromptRegistry } from '../prompts/codex-prompt-registry'
import { CodexSkillReport } from './codex-structured-skill-report'
import { CodexStructuredSessionAdapter } from '../session-lifecycle/codex-structured-session-adapter'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import {
  prepareCodexMessageDispatch,
  turnInputFor
} from '../turns/codex-structured-message-options'
import { createCodexDispatchEchoes } from '../turns/codex-structured-dispatch-echo'
import { createCodexTurnOpenWaits } from '../turns/codex-structured-turn-open-wait'

const WORKSPACE = '/tmp/codex-skills-workspace'

type SkillEntry = { name: string; path: string }

function readForceReload(params: unknown): boolean | undefined {
  return typeof params === 'object' &&
    params !== null &&
    'forceReload' in params &&
    typeof params.forceReload === 'boolean'
    ? params.forceReload
    : undefined
}

function readFirstCwd(params: unknown): string | undefined {
  if (typeof params !== 'object' || params === null || !('cwds' in params)) {
    return undefined
  }
  const { cwds } = params
  return Array.isArray(cwds) && typeof cwds[0] === 'string' ? cwds[0] : undefined
}

function skillsReply(cwd: string, skills: readonly SkillEntry[]) {
  return {
    data: [
      {
        cwd,
        skills: skills.map((s) => ({ name: s.name, path: s.path, enabled: true }))
      }
    ]
  }
}

function resolveTestLaunch(sessionId: string, commandEnv: Record<string, string> = {}) {
  return {
    command: 'codex',
    args: ['app-server'],
    cwd: WORKSPACE,
    commandEnv,
    location: { kind: 'local' as const, executionHostId: 'local' as const, wslDistro: null },
    codexHome: '/tmp/codex-home',
    resumeThreadId: null,
    sessionKey: sessionId
  }
}

function stubConnection(
  request: CodexSession['connection']['request'] = async () => ({})
): CodexSession['connection'] {
  return {
    pid: 1,
    closed: false,
    request,
    notify: () => {},
    respond: () => true,
    respondWithError: () => {},
    close: async () => true
  }
}

function stubCodexSession(
  skillReport: CodexSkillReport,
  overrides: Partial<CodexSession> = {}
): CodexSession {
  return {
    connection: stubConnection(),
    ended: false,
    fence: 1,
    acquisitionGeneration: 'gen',
    threadId: 'thread-1',
    turnOpenWaits: createCodexTurnOpenWaits(),
    prompts: new CodexPromptRegistry(),
    options: new Map(),
    reportedOptions: {},
    dispatchEchoes: createCodexDispatchEchoes(),
    translator: null,
    backgroundTasks: new CodexBackgroundTaskTracker('thread-1'),
    skillReport,
    ...overrides
  }
}

describe('CodexSkillReport and on-demand skills/changed refresh', () => {
  const journals = createTrackedJournalOpener({ legacyInputs: true })
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-codex-skill-report-'))
  })

  afterEach(async () => {
    vi.useRealTimers()
    await journals.closeAll()
    await closeTestAgentSessionRecordStores()
    await rm(root, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('refreshes only the visible picker on skills/changed, coalesces forced server reloads, and resolves idle pickers on demand', async () => {
    let currentSkills: SkillEntry[] = [
      { name: 'keep-skill', path: '/skills/keep-skill/SKILL.md' },
      { name: 'stale-skill', path: '/skills/stale-skill/SKILL.md' }
    ]
    let physicalHandlers: CodexAppServerConnectionHandlers = {}
    let physicalSpawns = 0
    let threadSeq = 0
    const skillsListCalls: { cwd?: string; forceReload?: boolean }[] = []

    const pool = new CodexSharedServerPool(
      async (_launch, handlers = {}) => {
        physicalSpawns += 1
        physicalHandlers = handlers
        let closed = false
        return {
          pid: 41_000,
          get closed() {
            return closed
          },
          closeResult: { root: 'exited', tree: 'exited' },
          request: async (method, params, options) => {
            let result: unknown = {}
            switch (method) {
              case 'initialize':
                result = { userAgent: 'stub-codex' }
                break
              case 'thread/start':
              case 'thread/resume': {
                const id = `thread-${++threadSeq}`
                result = {
                  thread: { id, turns: [] },
                  model: 'gpt-5-codex',
                  approvalPolicy: 'on-request'
                }
                break
              }
              case 'skills/list': {
                const cwd = readFirstCwd(params) ?? WORKSPACE
                skillsListCalls.push({ cwd, forceReload: readForceReload(params) })
                result = skillsReply(cwd, currentSkills)
                break
              }
              case 'thread/unsubscribe':
                result = { status: 'notLoaded' }
                break
              case 'thread/loaded/list':
              case 'thread/backgroundTerminals/list':
                result = { data: [], nextCursor: null }
                break
              default:
                result = {}
            }
            options?.onReply?.(result)
            return result
          },
          notify: () => {},
          respond: () => true,
          respondWithError: () => {},
          close: async () => {
            closed = true
            handlers.onExit?.(new Error('closed'), { expected: true })
            return true
          }
        }
      },
      async () => true,
      () => undefined
    )

    const adapter = new CodexStructuredSessionAdapter({
      resolveLaunch: async ({ identity }) =>
        resolveTestLaunch(identity.sessionId, { CODEX_HOME: '/tmp/codex-home' }),
      openConnection: (launch, handlers = {}) =>
        pool.open(launch, handlers, {
          codexVersion: 'codex-cli 0.167.0',
          sessionId: launch.env?.ORCA_AGENT_SESSION_ID ?? 'shared',
          skillRoots: []
        }),
      readProcessStartTime: async () => 1,
      mintLinkId: () => 'link-1',
      mintAcquisitionGeneration: () => 'gen-1'
    })

    const sessionIds = ['s-visible', 's-idle-desktop', 's-idle-mobile'] as const
    const openJournals = new Map<string, Awaited<ReturnType<typeof journals.open>>>()
    const store = await openTestAgentSessionRecordStore(join(root, 'store'))
    const subscribers = new AgentSessionSubscribers({
      readCommands: (sessionId, commandsOnRequest) =>
        commandReads.read(sessionId, commandsOnRequest)
    })
    const commandReads = createStructuredAgentSessionCommandReads(() => ({
      adapter,
      store
    }))
    const stopWatch = watchCommandInvalidations(
      adapter,
      () => store,
      (retired) => subscribers.republishCommands(retired)
    )

    try {
      for (const sid of sessionIds) {
        const journal = await journals.open({
          identity: {
            sessionId: sid,
            workspaceId: 'ws-1',
            hostId: 'local',
            agent: 'codex',
            providerHandle: codexProviderHandle(`thread-${sid}`)
          },
          stateDirectory: join(root, sid)
        })
        openJournals.set(sid, journal)
        const eventSink = createDeferredStructuredAgentSessionEventSink(testEventSinkLogging(sid))
        eventSink.bind({
          journal,
          fence: 1,
          publish: () => subscribers.publish(sid, journal, undefined, false)
        })
        await adapter.acquire({
          identity: {
            sessionId: sid,
            workspaceId: 'ws-1',
            hostId: 'local',
            agent: 'codex',
            providerHandle: codexProviderHandle(`thread-${sid}`)
          },
          fence: 1,
          spawnToken: `spawn-${sid}`,
          events: eventSink.sink
        })
        await adapter.open({
          sessionId: sid,
          fence: 1,
          acquisitionGeneration: 'gen-1',
          signal: new AbortController().signal
        })
      }

      // All three chats ride one shared Codex app-server and complete initial startup lists.
      expect(physicalSpawns).toBe(1)
      await vi.waitFor(() => expect(skillsListCalls).toHaveLength(3))
      expect(skillsListCalls.every((c) => c.forceReload === undefined)).toBe(true)
      skillsListCalls.length = 0

      // Subscribe desktop visible picker + idle desktop + idle mobile sessions.
      const visibleReads: Promise<unknown>[] = []
      const visibleEvents: AgentSessionSubscribeEvent[] = []
      const idleDesktopEvents: AgentSessionSubscribeEvent[] = []
      const idleMobileEvents: AgentSessionSubscribeEvent[] = []

      const unsubs = [
        subscribers.open({
          id: 'sub-visible',
          sessionId: 's-visible',
          journal: openJournals.get('s-visible')!,
          fence: 1,
          commandsOnRequest: true,
          emit: (event) => {
            visibleEvents.push(event)
            if (event.type === 'batch' && event.commandsChanged) {
              visibleReads.push(commandReads.settled('s-visible', true))
            }
          }
        }),
        subscribers.open({
          id: 'sub-idle-desktop',
          sessionId: 's-idle-desktop',
          journal: openJournals.get('s-idle-desktop')!,
          fence: 1,
          commandsOnRequest: true,
          emit: (event) => {
            idleDesktopEvents.push(event)
          }
        }),
        subscribers.open({
          id: 'sub-idle-mobile',
          sessionId: 's-idle-mobile',
          journal: openJournals.get('s-idle-mobile')!,
          fence: 1,
          boundedFrames: true,
          commandsOnRequest: true,
          emit: (event) => {
            idleMobileEvents.push(event)
          }
        })
      ]

      try {
        // Wait for initial subscriber emission and clear startup read tracking.
        await vi.waitFor(() => {
          expect(visibleEvents.length).toBeGreaterThan(0)
          expect(idleDesktopEvents.length).toBeGreaterThan(0)
          expect(idleMobileEvents.length).toBeGreaterThan(0)
        })
        visibleReads.length = 0
        skillsListCalls.length = 0

        // Shared skill edit updates directory and fires one server-wide skills/changed notification.
        currentSkills = [
          { name: 'keep-skill', path: '/skills/keep-skill/SKILL.md' },
          { name: 'fresh-skill', path: '/skills/fresh-skill/SKILL.md' }
        ]
        physicalHandlers.onNotification?.('skills/changed', {})

        // Only the visible picker refreshes immediately, using forceReload: true.
        await vi.waitFor(() => expect(visibleReads).toHaveLength(1))
        await visibleReads[0]
        expect(skillsListCalls).toEqual([{ cwd: WORKSPACE, forceReload: true }])

        // Passive reads on idle sessions never trigger skills/list.
        expect(adapter.readCommands('s-idle-desktop')?.map((c) => c.name)).toContain('stale-skill')
        expect(skillsListCalls).toHaveLength(1)
        expect(
          idleDesktopEvents.some((e) => e.type === 'batch' && e.commandsChanged === true)
        ).toBe(true)
        expect(idleMobileEvents.some((e) => e.type === 'batch' && e.commandsChanged === true)).toBe(
          true
        )

        // Opening the second picker reuses the shared server's forced reload for this generation.
        const secondResult = await commandReads.settled('s-idle-mobile', true)
        expect(secondResult.commandsPending).toBe(false)
        expect(secondResult.commands?.map((c) => c.name)).toEqual([
          'model',
          'effort',
          'clear',
          'compact',
          'goal',
          'keep-skill',
          'fresh-skill'
        ])
        expect(skillsListCalls).toEqual([{ cwd: WORKSPACE, forceReload: true }])

        // Reopening while clean triggers zero additional skills/list requests.
        await commandReads.settled('s-idle-mobile', true)
        expect(skillsListCalls).toHaveLength(1)

        // A later skills/changed invalidates the generation cache and forces one fresh RPC on demand.
        currentSkills = [{ name: 'v2-skill', path: '/skills/v2-skill/SKILL.md' }]
        physicalHandlers.onNotification?.('skills/changed', {})
        await vi.waitFor(() => expect(visibleReads).toHaveLength(2))
        await visibleReads[1]
        expect(skillsListCalls).toEqual([
          { cwd: WORKSPACE, forceReload: true },
          { cwd: WORKSPACE, forceReload: true }
        ])
        const thirdResult = await commandReads.settled('s-idle-desktop', true)
        expect(thirdResult.commands?.map((c) => c.name)).toContain('v2-skill')
        expect(thirdResult.commandsPending).toBe(false)
        expect(skillsListCalls).toHaveLength(2)
      } finally {
        unsubs.forEach((stop) => stop())
      }
    } finally {
      stopWatch()
      await adapter.closeAll()
    }
  })

  it('coalesces concurrent demand and retries mid-flight skills/changed even when the earlier attempt fails', async () => {
    let skills: SkillEntry[] = [{ name: 'v1', path: '/skills/v1/SKILL.md' }]
    let pendingList: PromiseWithResolvers<unknown> | null = null
    const requests: { forceReload?: boolean }[] = []

    const report = new CodexSkillReport({
      connection: {
        request: async (_method, params) => {
          requests.push({ forceReload: readForceReload(params) })
          if (pendingList) {
            const d = pendingList
            pendingList = null
            return await d.promise
          }
          return skillsReply(WORKSPACE, skills)
        }
      },
      cwd: WORKSPACE,
      sessionId: 's-coalesce',
      isCurrent: () => true,
      publish: () => {}
    })

    // Case 1: concurrent ensureFresh calls share one forced request.
    report.markStale()
    pendingList = Promise.withResolvers()
    const deferredFirst = pendingList
    const waiters = Promise.all([report.ensureFresh(), report.ensureFresh(), report.ensureFresh()])
    deferredFirst.resolve(skillsReply(WORKSPACE, skills))
    await waiters
    expect(requests).toEqual([{ forceReload: true }])
    expect(report.isStale()).toBe(false)

    // Case 2: skills/changed arrives during an active ensureFresh -> runs one follow-up forced list.
    report.markStale()
    pendingList = Promise.withResolvers()
    const inFlight = pendingList
    const demand = report.ensureFresh()
    skills = [{ name: 'v2', path: '/skills/v2/SKILL.md' }]
    report.markStale()
    inFlight.resolve(skillsReply(WORKSPACE, [{ name: 'v1', path: '/skills/v1/SKILL.md' }]))
    await demand
    expect(requests).toEqual([{ forceReload: true }, { forceReload: true }, { forceReload: true }])
    expect(report.read()?.some((c) => c.name === 'v2')).toBe(true)
    expect(report.isStale()).toBe(false)

    // Case 3: skills/changed during idle background refresh leaves stale=true without relaunching.
    pendingList = Promise.withResolvers()
    const startupDeferred = pendingList
    const bgRefresh = report.refresh()
    skills = [{ name: 'v3', path: '/skills/v3/SKILL.md' }]
    report.markStale()
    startupDeferred.resolve(skillsReply(WORKSPACE, [{ name: 'v2', path: '/skills/v2/SKILL.md' }]))
    await bgRefresh
    expect(requests).toHaveLength(4)
    expect(requests[3]).toEqual({ forceReload: undefined })
    expect(report.isStale()).toBe(true)
    await report.ensureFresh()
    expect(requests).toHaveLength(5)
    expect(requests[4]).toEqual({ forceReload: true })
    expect(report.read()?.some((c) => c.name === 'v3')).toBe(true)

    // Case 4: skills/changed arrives mid-flight before the initiating ensureFresh fails -> retries newer gen.
    report.markStale()
    pendingList = Promise.withResolvers()
    const failingAttempt = pendingList
    const soleDemand = report.ensureFresh()
    skills = [{ name: 'v4', path: '/skills/v4/SKILL.md' }]
    report.markStale()
    failingAttempt.reject(new Error('transient timeout on superseded generation'))
    await soleDemand
    expect(requests).toHaveLength(7)
    expect(requests[5]).toEqual({ forceReload: true })
    expect(requests[6]).toEqual({ forceReload: true })
    expect(report.read()?.some((c) => c.name === 'v4')).toBe(true)
    expect(report.isStale()).toBe(false)
  })

  it('validates picked skills against fresh forced list on dispatch without penalizing plain messages', async () => {
    let skills: SkillEntry[] = [{ name: 'removed-skill', path: '/skills/removed/SKILL.md' }]
    const listCalls: { forceReload?: boolean }[] = []
    const skillReport = new CodexSkillReport({
      connection: {
        request: async (_method, params) => {
          listCalls.push({ forceReload: readForceReload(params) })
          return skillsReply(WORKSPACE, skills)
        }
      },
      cwd: WORKSPACE,
      sessionId: 's-dispatch',
      isCurrent: () => true,
      publish: () => {}
    })
    await skillReport.refresh()
    listCalls.length = 0

    const session = stubCodexSession(skillReport)

    skills = [{ name: 'added-skill', path: '/skills/added/SKILL.md' }]
    skillReport.markStale()

    // Plain message with no picked skills does not force skills/list.
    await prepareCodexMessageDispatch(
      session,
      {
        sessionId: 's-dispatch',
        fence: 1,
        clientMessageId: 'm-plain',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hello' }] }
      },
      () => true
    )
    expect(listCalls).toHaveLength(0)

    // Message picking both an added skill and a removed skill refreshes with forceReload before building turn input.
    const bodyWithSkills = {
      kind: 'message' as const,
      role: 'user' as const,
      blocks: [{ type: 'text' as const, text: 'Run $added-skill and $removed-skill' }],
      skills: [
        { name: 'added-skill', path: '/skills/added/SKILL.md' },
        { name: 'removed-skill', path: '/skills/removed/SKILL.md' }
      ]
    }
    await prepareCodexMessageDispatch(
      session,
      {
        sessionId: 's-dispatch',
        fence: 1,
        clientMessageId: 'm-picked',
        body: bodyWithSkills
      },
      () => true
    )
    expect(listCalls).toEqual([{ forceReload: true }])

    const items = turnInputFor(session, bodyWithSkills)
    expect(items).toContainEqual({
      type: 'skill',
      name: 'added-skill',
      path: '/skills/added/SKILL.md'
    })
    expect(items).not.toContainEqual(expect.objectContaining({ name: 'removed-skill' }))

    // Failed forced refresh after skills/changed must not validate a stale/removed skill,
    // while retaining the last usable catalog for the picker.
    let failMode: 'ok' | 'fail' | 'unsupported' = 'fail'
    const guardedReport = new CodexSkillReport({
      connection: {
        request: async () => {
          if (failMode === 'fail') {
            throw new Error('temporary skills/list failure')
          }
          if (failMode === 'unsupported') {
            throw new CodexAppServerUnsupportedError('method not found')
          }
          return skillsReply(WORKSPACE, [{ name: 'old-skill', path: '/skills/old/SKILL.md' }])
        }
      },
      cwd: WORKSPACE,
      sessionId: 's-fail-guard',
      isCurrent: () => true,
      publish: () => {}
    })
    const oldBody = {
      kind: 'message' as const,
      role: 'user' as const,
      blocks: [{ type: 'text' as const, text: 'Run $old-skill' }],
      skills: [{ name: 'old-skill', path: '/skills/old/SKILL.md' }]
    }
    const guardedSession: CodexSession = { ...session, skillReport: guardedReport }

    // Startup failure leaves report unpopulated -> omit unverified skill item.
    await guardedReport.refresh()
    expect(guardedReport.read()).toBeUndefined()
    expect(turnInputFor(guardedSession, oldBody)).not.toContainEqual(
      expect.objectContaining({ type: 'skill' })
    )

    // After populating, a failed post-skills/changed refresh keeps picker rows but omits stale skill item.
    failMode = 'ok'
    await guardedReport.ensureFresh()
    expect(turnInputFor(guardedSession, oldBody)).toContainEqual({
      type: 'skill',
      name: 'old-skill',
      path: '/skills/old/SKILL.md'
    })
    failMode = 'fail'
    guardedReport.markStale()
    await guardedReport.ensureFresh()
    expect(guardedReport.read()?.some((c) => c.name === 'old-skill')).toBe(true)
    expect(guardedReport.isPending()).toBe(true)
    expect(turnInputFor(guardedSession, oldBody)).not.toContainEqual(
      expect.objectContaining({ type: 'skill' })
    )

    // Unsupported servers pass picked skills through unchanged.
    failMode = 'unsupported'
    await guardedReport.ensureFresh()
    expect(guardedReport.hasSkillPath('/skills/old/SKILL.md')).toBeUndefined()
    expect(turnInputFor(guardedSession, oldBody)).toContainEqual({
      type: 'skill',
      name: 'old-skill',
      path: '/skills/old/SKILL.md'
    })
  })

  it('reports commandsPending on transient failures, retries unpopulated startup reports on demand, and disables on unsupported', async () => {
    let mode: 'ok' | 'fail' | 'unsupported' = 'fail'
    let holdList: PromiseWithResolvers<unknown> | null = null
    let skills: SkillEntry[] = [{ name: 'recovered-skill', path: '/skills/recovered/SKILL.md' }]
    let handlers: CodexAppServerConnectionHandlers = {}
    const listCalls: { forceReload?: boolean }[] = []

    const atRestFallback = [
      { name: 'fallback-skill', kind: 'skill' as const, path: '/fallback/SKILL.md' }
    ]
    const adapter = new CodexStructuredSessionAdapter({
      atRestCommands: {
        read: () => atRestFallback,
        settled: async () => atRestFallback,
        snapshot: () => ({ commands: atRestFallback, commandsPending: false }),
        onChange: () => () => {}
      },
      resolveLaunch: async ({ identity }) => resolveTestLaunch(identity.sessionId),
      openConnection: async (_launch, h = {}) => {
        handlers = h
        return stubConnection(async (method, params) => {
          if (method === 'initialize') {
            return { userAgent: 'stub-codex' }
          }
          if (method === 'thread/start' || method === 'thread/resume') {
            return {
              thread: { id: 'thread-retry', turns: [] },
              model: 'gpt-5-codex',
              approvalPolicy: 'on-request'
            }
          }
          if (method === 'skills/list') {
            listCalls.push({ forceReload: readForceReload(params) })
            if (holdList) {
              const d = holdList
              holdList = null
              return await d.promise
            }
            if (mode === 'fail') {
              throw new Error('temporary rpc timeout')
            }
            if (mode === 'unsupported') {
              throw new CodexAppServerUnsupportedError('method not found')
            }
            return skillsReply(WORKSPACE, skills)
          }
          return {}
        })
      },
      readProcessStartTime: async () => 1,
      mintLinkId: () => 'link-1',
      mintAcquisitionGeneration: () => 'gen-1'
    })

    const sid = 's-retry'
    const journal = await journals.open({
      identity: {
        sessionId: sid,
        workspaceId: 'ws-1',
        hostId: 'local',
        agent: 'codex',
        providerHandle: codexProviderHandle('thread-retry')
      },
      stateDirectory: join(root, sid)
    })
    const store = await openTestAgentSessionRecordStore(join(root, 'store-retry'))
    vi.spyOn(store, 'getRecord').mockReturnValue(
      agentSessionRecordFixture({ sessionId: sid, provider: 'codex' })
    )
    const commandReads = createStructuredAgentSessionCommandReads(() => ({ adapter, store }))
    const openAtFence = async (fence: number) => {
      const sink = createDeferredStructuredAgentSessionEventSink(testEventSinkLogging(sid))
      sink.bind({ journal, fence, publish: () => {} })
      await adapter.acquire({
        identity: {
          sessionId: sid,
          workspaceId: 'ws-1',
          hostId: 'local',
          agent: 'codex',
          providerHandle: codexProviderHandle('thread-retry')
        },
        fence,
        spawnToken: `spawn-${fence}`,
        events: sink.sink
      })
      await adapter.open({
        sessionId: sid,
        fence,
        acquisitionGeneration: 'gen-1',
        signal: new AbortController().signal
      })
    }

    try {
      await openAtFence(1)

      // Startup skills/list failed transiently -> unpopulated live report stays pending.
      await vi.waitFor(() => expect(listCalls).toHaveLength(1))
      expect(adapter.readCommands(sid)).toBeUndefined()
      expect(adapter.commandsPending(sid)).toBe(true)

      // Picker retries live report; while still failing, falls back to at-rest with commandsPending: true.
      const stillFailing = await commandReads.settled(sid, true)
      expect(listCalls).toEqual([{ forceReload: undefined }, { forceReload: undefined }])
      expect(stillFailing).toEqual({ commands: atRestFallback, commandsPending: true })

      // Once server recovers, picker demand retries and populates live commands with commandsPending: false.
      mode = 'ok'
      const recovered = await commandReads.settled(sid, true)
      expect(listCalls).toHaveLength(3)
      expect(recovered.commandsPending).toBe(false)
      expect(recovered.commands?.map((c) => c.name)).toContain('recovered-skill')

      // After skills/changed, transient failure retains last usable live commands and reports commandsPending: true.
      mode = 'fail'
      skills = [{ name: 'after-change-skill', path: '/skills/after-change/SKILL.md' }]
      handlers.onNotification?.('skills/changed', {})
      const staleFailure = await commandReads.settled(sid, true)
      expect(listCalls).toHaveLength(4)
      expect(listCalls[3]).toEqual({ forceReload: true })
      expect(staleFailure.commands?.map((c) => c.name)).toContain('recovered-skill')
      expect(staleFailure.commandsPending).toBe(true)

      // Subsequent demand after recovery settles cleanly with commandsPending: false.
      mode = 'ok'
      const settledAfterChange = await commandReads.settled(sid, true)
      expect(listCalls).toHaveLength(5)
      expect(settledAfterChange.commands?.map((c) => c.name)).toContain('after-change-skill')
      expect(settledAfterChange.commandsPending).toBe(false)

      // Closing the live session mid-refresh must never return the former owner's rows as settled.
      mode = 'ok'
      holdList = Promise.withResolvers()
      const deferredClose = holdList
      handlers.onNotification?.('skills/changed', {})
      const closedMidWait = commandReads.settled(sid, true)
      await vi.waitFor(() => expect(listCalls).toHaveLength(6))
      await adapter.closeSession(sid)
      deferredClose.resolve(skillsReply(WORKSPACE, skills))
      expect(await closedMidWait).toEqual({ commands: atRestFallback, commandsPending: false })

      // Re-opening into a failing startup and replacing mid-wait falls back to at-rest with commandsPending: true.
      mode = 'ok'
      await openAtFence(2)
      await vi.waitFor(() => expect(adapter.readCommands(sid)).toBeDefined())
      holdList = Promise.withResolvers()
      const deferredReplace = holdList
      handlers.onNotification?.('skills/changed', {})
      const replacedMidWait = commandReads.settled(sid, true)
      await vi.waitFor(() => expect(listCalls).toHaveLength(8))
      // Replace with a new acquisition whose startup skills/list fails transiently.
      mode = 'fail'
      await adapter.closeSession(sid)
      await openAtFence(3)
      await vi.waitFor(() => expect(adapter.commandsPending(sid)).toBe(true))
      deferredReplace.resolve(skillsReply(WORKSPACE, skills))
      expect(await replacedMidWait).toEqual({ commands: atRestFallback, commandsPending: true })

      // Unsupported method stops retries and clears commandsPending immediately.
      mode = 'unsupported'
      const beforeUnsupported = listCalls.length
      handlers.onNotification?.('skills/changed', {})
      const unsupportedResult = await commandReads.settled(sid, true)
      expect(listCalls).toHaveLength(beforeUnsupported + 1)
      expect(unsupportedResult.commandsPending).toBe(false)
      expect(adapter.commandsPending(sid)).toBe(false)
      handlers.onNotification?.('skills/changed', {})
      await commandReads.settled(sid, true)
      expect(listCalls).toHaveLength(beforeUnsupported + 1)
    } finally {
      await adapter.closeAll()
    }
  })
})
