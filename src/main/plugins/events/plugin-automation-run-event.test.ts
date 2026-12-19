import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import {
  AUTOMATION_RUN_CANCELLED_ERROR,
  type AutomationRun
} from '../../../shared/automations/history/automation-run'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import {
  PLUGIN_AUTOMATION_RUN_FINISHED_SINCE,
  PLUGIN_EVENT_CAPABILITY,
  PLUGIN_EVENT_NAMES,
  PLUGIN_EVENT_SINCE,
  pluginEventCapabilityGranted
} from '../../../shared/plugins/contributions/plugin-event-contribution'
import {
  PLUGIN_AUTOMATION_RUN_FINISHED_STATUSES,
  PLUGIN_EVENT_PAYLOAD_SCHEMAS,
  automationRunFinishedPayloadSchema
} from '../../../shared/plugins/events/plugin-events'
import { PLUGIN_SCHEMA_NEWEST_SINCE } from '../../../shared/plugins/installation/plugin-host-version'
import { satisfiesOrcaEngineRange } from '../../../shared/plugins/manifest/plugin-manifest-engine-range'
import { parsePluginManifest } from '../../../shared/plugins/manifest/plugin-manifest'
import type { PublishAutomationsChanged } from '../../../shared/remote-runtime/session-graph/runtime-client-events'
import {
  createAutomationRunWriter,
  type AutomationRunFinishedNotice
} from '../../automations/run-history/run-writer'
import { markPrimaryStateWriteDurable } from '../../persistence/loading-store/profile-writing/primary-state-write-runtime'
import { foldAutomationEvent } from '../../persistence/scheduling-automations/automation-run-occurrence-folding'
import {
  createAutomationRun,
  recordRepeatedAutomationSkip,
  snapshotAutomationRunWorkspaceDisplayName,
  updateAutomationRun,
  type AutomationRunOperations
} from '../../persistence/scheduling-automations/automation-run-operations'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { deliverPluginEvent } from './plugin-event-delivery'
import { projectPluginAutomationRunFinishedPayload } from './plugin-automation-run-event'
import { pluginFrameEventPayload } from '../workers/host-api/plugin-workspace-projection'
import type { PluginWorkerHandle } from '../workers/parent-process/plugin-host-process-types'

const SLOT = Date.parse('2026-11-30T09:30:00Z')

const BASE_AUTOMATION: Automation = {
  id: 'auto-1',
  name: 'Nightly check',
  prompt: 'Secret prompt that must never reach plugins',
  precheck: null,
  agentId: 'claude',
  projectId: 'repo-1',
  executionTargetType: 'local',
  executionTargetId: 'local',
  schedulerOwner: 'local_host_service',
  workspaceMode: 'existing',
  workspaceId: 'repo-1::/tmp/repo/wt1',
  baseBranch: null,
  reuseSession: false,
  rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=30',
  dtstart: SLOT,
  timezone: 'UTC',
  timezoneExplicit: true,
  enabled: true,
  nextRunAt: SLOT,
  missedRunPolicy: 'run_once_within_grace',
  missedRunGraceMinutes: 720,
  createdAt: SLOT,
  updatedAt: SLOT
}

function makeRun(overrides: Partial<AutomationRun> = {}): AutomationRun {
  return {
    id: 'run-1',
    automationId: 'auto-1',
    title: 'Nightly check run 1',
    scheduledFor: SLOT,
    status: 'completed',
    trigger: 'scheduled',
    workspaceId: 'repo-1::/tmp/repo/wt1',
    sessionKind: 'terminal',
    chatSessionId: null,
    terminalSessionId: null,
    terminalPaneKey: null,
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: SLOT + 1_000,
    dispatchedAt: SLOT + 1_000,
    createdAt: SLOT,
    ...overrides
  }
}

function createWriterHarness() {
  let writeGeneration = 0
  let durableWriteGeneration = -1
  let pauseWriteGeneration = false
  const durableWriteListeners = new Set<(generation: number) => void>()
  const emitDurableWrite = (generation: number): void => {
    durableWriteGeneration = Math.max(durableWriteGeneration, generation)
    for (const listener of Array.from(durableWriteListeners)) {
      listener(durableWriteGeneration)
    }
  }
  const operations: AutomationRunOperations = {
    state: getDefaultPersistedState('/home/test'),
    flush: () => {
      if (!pauseWriteGeneration) {
        writeGeneration += 1
      }
    },
    recordManualRun: () => {},
    getWorkspaceDisplayName: () => null
  }
  operations.state.automations = [BASE_AUTOMATION]
  let flushImpl: () => Promise<void> = async () => {}
  const flushPendingOrThrowAsync = vi.fn(async () => {
    await flushImpl()
    emitDurableWrite(writeGeneration)
  })
  const publish = vi.fn<PublishAutomationsChanged>()
  const finished: AutomationRunFinishedNotice[] = []
  const writer = createAutomationRunWriter(
    {
      createAutomationRun: (...args) => createAutomationRun(operations, ...args),
      updateAutomationRun: (result) => updateAutomationRun(operations, result),
      recordRepeatedAutomationSkip: (...args) => recordRepeatedAutomationSkip(operations, ...args),
      foldAutomationEvent: (id, event) => foldAutomationEvent(operations, id, event),
      advanceAutomationNextRun: () => undefined,
      automationChangeSelector: () => undefined,
      flushPendingOrThrowAsync,
      onDurableWrite: (listener) => {
        durableWriteListeners.add(listener)
        return () => durableWriteListeners.delete(listener)
      },
      getWriteGeneration: () => writeGeneration,
      getDurableWriteGeneration: () => durableWriteGeneration
    },
    publish,
    (notice) => finished.push(notice)
  )
  return {
    operations,
    writer,
    finished,
    publish,
    flushPendingOrThrowAsync,
    setFlush: (next: () => Promise<void>) => {
      flushImpl = next
    },
    emitDurableWrite,
    setGenerations: (nextWrite: number, nextDurable: number) => {
      writeGeneration = nextWrite
      durableWriteGeneration = nextDurable
    },
    setPauseWriteGeneration: (paused: boolean) => {
      pauseWriteGeneration = paused
    },
    getWriteGeneration: () => writeGeneration,
    durableWriteListenerCount: () => durableWriteListeners.size
  }
}

function makeDiscoveredPlugin(
  id: string,
  capabilities: { kind: 'automation:read' | 'workspace:read' }[]
): ValidDiscoveredPlugin {
  const parsed = parsePluginManifest({
    manifestVersion: 2,
    execution: 'trusted-worker',
    id,
    publisher: 'samples',
    name: id,
    version: '1.0.0',
    engines: { orca: `>=${PLUGIN_AUTOMATION_RUN_FINISHED_SINCE}` },
    main: 'worker.js',
    capabilities,
    contributes: { events: [{ on: 'automation.run.finished' }] }
  })
  if (!parsed.ok) {
    throw new Error(`manifest failed: ${parsed.error}`)
  }
  return {
    pluginKey: `samples.${id}`,
    manifest: parsed.manifest,
    rootDir: `/tmp/${id}`,
    contentHash: 'hash',
    consentFingerprint: 'fp',
    isDev: false
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('automation.run.finished contract', () => {
  it('registers the event with automation:read capability and engine floor coverage', () => {
    expect(PLUGIN_EVENT_NAMES).toContain('automation.run.finished')
    expect(PLUGIN_EVENT_CAPABILITY['automation.run.finished']).toBe('automation:read')
    expect(pluginEventCapabilityGranted('automation.run.finished', ['automation:read'])).toBe(true)
    expect(pluginEventCapabilityGranted('automation.run.finished', ['workspace:read'])).toBe(false)
    expect(pluginEventCapabilityGranted('automation.run.finished', null)).toBe(false)
    expect(PLUGIN_EVENT_SINCE['automation.run.finished']).toBe(PLUGIN_AUTOMATION_RUN_FINISHED_SINCE)
    expect(
      satisfiesOrcaEngineRange(
        PLUGIN_SCHEMA_NEWEST_SINCE,
        `>=${PLUGIN_EVENT_SINCE['automation.run.finished']}`
      )
    ).toBe(true)
    expect(PLUGIN_EVENT_PAYLOAD_SCHEMAS['automation.run.finished']).toBe(
      automationRunFinishedPayloadSchema
    )
  })

  it('accepts all 6 final statuses, rejects non-final statuses, and strips prompt and error fields', () => {
    const base = {
      automationId: 'auto-1',
      runId: 'run-1',
      trigger: 'scheduled',
      scheduledFor: SLOT,
      startedAt: SLOT + 500,
      finishedAt: SLOT + 2_000
    }
    for (const status of PLUGIN_AUTOMATION_RUN_FINISHED_STATUSES) {
      const parsed = automationRunFinishedPayloadSchema.safeParse({
        ...base,
        status,
        prompt: 'top secret prompt',
        error: 'raw error',
        outputSnapshot: { content: 'secret output' },
        precheckResult: { stdout: 'secret stdout' }
      })
      expect(parsed.success).toBe(true)
      if (parsed.success) {
        expect(parsed.data).toEqual({ ...base, status })
        for (const key of ['prompt', 'error', 'outputSnapshot', 'precheckResult']) {
          expect(key in parsed.data).toBe(false)
        }
      }
    }
    for (const nonFinal of ['pending', 'dispatching', 'dispatched']) {
      expect(
        automationRunFinishedPayloadSchema.safeParse({ ...base, status: nonFinal }).success
      ).toBe(false)
    }
  })
})

describe('projectPluginAutomationRunFinishedPayload', () => {
  it('projects a completed chat/bot run with folder workspaceId and chatSessionId without prompt/error', () => {
    const run = makeRun({
      status: 'completed',
      sessionKind: 'chat',
      chatSessionId: 'chat-session-42',
      workspaceId: 'folder:00000000-0000-4000-8000-000000000001',
      error: 'ignored error text',
      outputSnapshot: {
        format: 'plain_text',
        content: 'secret output',
        capturedAt: SLOT + 3_000,
        truncated: false
      }
    })
    const payload = projectPluginAutomationRunFinishedPayload({
      run,
      scheduledFor: SLOT,
      finishedAt: SLOT + 5_000
    })
    expect(payload).toEqual({
      automationId: 'auto-1',
      runId: 'run-1',
      trigger: 'scheduled',
      status: 'completed',
      scheduledFor: SLOT,
      startedAt: SLOT + 1_000,
      finishedAt: SLOT + 5_000,
      workspaceId: 'folder:00000000-0000-4000-8000-000000000001',
      sessionId: 'chat-session-42'
    })
  })

  it('projects a completed terminal run with identity workspaceId and provider sessionId, never terminalSessionId', () => {
    const worktreeId = 'repo-1::/Users/dev/worktrees/wt1'
    const store = {
      getWorktreeMeta: (id: string) =>
        id === worktreeId ? { hostId: 'local', instanceId: 'inst-9' } : undefined,
      getWorktreeMetaForHost: (id: string, hostId: string) =>
        id === worktreeId && hostId === 'local'
          ? { hostId: 'local', instanceId: 'inst-9' }
          : undefined
    }
    const run = makeRun({
      status: 'completed',
      sessionKind: 'terminal',
      workspaceId: worktreeId,
      terminalSessionId: 'ui-tab-should-never-leak',
      terminalPaneKey: 'tab-1:leaf-1'
    })
    const payload = projectPluginAutomationRunFinishedPayload(
      { run, scheduledFor: SLOT, finishedAt: SLOT + 6_000 },
      {
        store,
        agentStatuses: () => [
          { paneKey: 'tab-1:leaf-1', providerSession: { id: 'provider-sess-7' } }
        ]
      }
    )
    expect(payload).toEqual({
      automationId: 'auto-1',
      runId: 'run-1',
      trigger: 'scheduled',
      status: 'completed',
      scheduledFor: SLOT,
      startedAt: SLOT + 1_000,
      finishedAt: SLOT + 6_000,
      workspaceId: 'identity:wt2:local:inst-9',
      sessionId: 'provider-sess-7'
    })

    const withoutAgentSession = projectPluginAutomationRunFinishedPayload(
      { run, scheduledFor: SLOT, finishedAt: SLOT + 6_000 },
      { store, agentStatuses: () => [] }
    )
    expect(withoutAgentSession?.sessionId).toBeUndefined()
  })

  it('sets startedAt to null and omits workspaceId on pre-launch skips', () => {
    for (const status of [
      'skipped_missed',
      'skipped_unavailable',
      'skipped_needs_interactive_auth'
    ] as const) {
      const run = makeRun({
        status,
        workspaceId: null,
        startedAt: SLOT + 100,
        dispatchedAt: null,
        launchedAt: undefined
      })
      const payload = projectPluginAutomationRunFinishedPayload({
        run,
        scheduledFor: SLOT,
        finishedAt: SLOT + 2_000
      })
      expect(payload).toEqual({
        automationId: 'auto-1',
        runId: 'run-1',
        trigger: 'scheduled',
        status,
        scheduledFor: SLOT,
        startedAt: null,
        finishedAt: SLOT + 2_000
      })
      expect('workspaceId' in (payload ?? {})).toBe(false)
    }
  })

  it('preserves precheckResult.startedAt for skipped_precheck and emits dispatch_failed', () => {
    const precheckRun = makeRun({
      status: 'skipped_precheck',
      startedAt: SLOT + 500,
      dispatchedAt: null,
      precheckResult: {
        command: 'git status --porcelain',
        exitCode: 1,
        timedOut: false,
        durationMs: 42,
        stdout: 'secret stdout',
        stderr: 'secret stderr',
        stdoutTruncated: false,
        stderrTruncated: false,
        error: null,
        startedAt: SLOT + 250,
        completedAt: SLOT + 292
      }
    })
    const precheckPayload = projectPluginAutomationRunFinishedPayload({
      run: precheckRun,
      scheduledFor: SLOT,
      finishedAt: SLOT + 300
    })
    expect(precheckPayload?.status).toBe('skipped_precheck')
    expect(precheckPayload?.startedAt).toBe(SLOT + 250)

    const failedPayload = projectPluginAutomationRunFinishedPayload({
      run: makeRun({
        status: 'dispatch_failed',
        error: 'failed to spawn',
        startedAt: SLOT + 400,
        dispatchedAt: null
      }),
      scheduledFor: SLOT,
      finishedAt: SLOT + 900
    })
    expect(failedPayload?.status).toBe('dispatch_failed')
    expect(failedPayload?.startedAt).toBe(SLOT + 400)
  })

  it('strips path-bearing worktree workspaceId in panel/frame projection while keeping identity: and folder:', () => {
    const base = {
      automationId: 'auto-1',
      runId: 'run-1',
      trigger: 'scheduled' as const,
      status: 'completed' as const,
      scheduledFor: SLOT,
      startedAt: SLOT + 100,
      finishedAt: SLOT + 500
    }
    const withIdentity = { ...base, workspaceId: 'identity:wt2:local:inst-1' }
    const withFolder = { ...base, workspaceId: 'folder:00000000-0000-4000-8000-000000000001' }
    const withRawPath = { ...base, workspaceId: 'repo-1::/Users/dev/secret/path' }

    expect(pluginFrameEventPayload('automation.run.finished', withIdentity)).toEqual(withIdentity)
    expect(pluginFrameEventPayload('automation.run.finished', withFolder)).toEqual(withFolder)
    expect(pluginFrameEventPayload('automation.run.finished', withRawPath)).toEqual(base)
  })
})

const failFlush =
  (message = 'disk busy') =>
  async (): Promise<void> => {
    throw new Error(message)
  }

const okFlush = async (): Promise<void> => {}

const commentEvent = (key: string, occurredAt: number, subject?: string) => ({
  key,
  source: 'github',
  event: 'comment',
  ...(subject ? { subject } : {}),
  occurredAt
})

const expectNotice = (
  actual: AutomationRunFinishedNotice | undefined,
  id: string,
  status: AutomationRun['status'],
  scheduledFor: number,
  finishedAt: number
): void => expect(actual).toMatchObject({ scheduledFor, finishedAt, run: { id, status } })

const setupHarness = () => {
  vi.useFakeTimers({ toFake: ['Date'], now: SLOT })
  return createWriterHarness()
}

type WriterHarness = ReturnType<typeof createWriterHarness>

const expectFail = (promise: Promise<unknown>, message = 'disk busy') =>
  expect(promise).rejects.toThrow(message)

const createSkippedRun = async (h: WriterHarness, at = SLOT) => {
  const skipped = await h.writer.createRun(BASE_AUTOMATION, at, 'scheduled')
  vi.setSystemTime(at + 1_000)
  await h.writer.commitRun({
    runId: skipped.id,
    status: 'skipped_unavailable',
    error: 'Host offline'
  })
  return skipped
}

const startFailedCompletedCommit = async (h: WriterHarness) => {
  const created = await h.writer.createRun(BASE_AUTOMATION, SLOT, 'scheduled')
  h.publish.mockClear()
  vi.setSystemTime(SLOT + 2_000)
  h.setFlush(failFlush())
  await expectFail(h.writer.commitRun({ runId: created.id, status: 'completed' }))
  return { created, requiredGeneration: h.getWriteGeneration() }
}

const failRepeatSkip = async (h: WriterHarness, nextSlot: number) => {
  h.publish.mockClear()
  vi.setSystemTime(nextSlot + 500)
  h.setFlush(failFlush())
  await expectFail(h.writer.repeatSkip(BASE_AUTOMATION.id, 'Host offline', nextSlot))
  return h.getWriteGeneration()
}

const startFailedPtyCompletion = async (h: WriterHarness) => {
  const created = await h.writer.createRun(BASE_AUTOMATION, SLOT, 'scheduled')
  vi.setSystemTime(SLOT + 1_000)
  await h.writer.commitRun({ runId: created.id, status: 'dispatched', terminalPtyId: 'pty-1' })
  vi.setSystemTime(SLOT + 2_000)
  h.setFlush(failFlush())
  await expectFail(
    h.writer.commitRun({ runId: created.id, status: 'completed', terminalPtyId: 'pty-1' })
  )
  expect(h.finished).toHaveLength(0)
  return created
}

const finishPtyReplacement = async (h: WriterHarness, runId: string) => {
  h.setFlush(okFlush)
  vi.setSystemTime(SLOT + 4_000)
  const replaced = await h.writer.commitRun({ runId, status: 'completed', terminalPtyId: null })
  expect(replaced.committed).toBe(true)
  expect(replaced.run.terminalPtyId).toBeNull()
  expect(h.finished).toHaveLength(1)
  expect(h.durableWriteListenerCount()).toBe(0)
  h.emitDurableWrite(h.getWriteGeneration() + 1)
  expect(h.finished).toHaveLength(1)
  return replaced
}

const recoverFailedCompletion = async (h: WriterHarness) => {
  const { created, requiredGeneration } = await startFailedCompletedCommit(h)
  expect(h.publish).toHaveBeenCalledTimes(0)
  expect(h.finished).toHaveLength(0)
  h.emitDurableWrite(requiredGeneration)
  expect(h.publish.mock.calls).toEqual([[{ reason: 'run' }]])
  expect(h.finished).toHaveLength(1)
  expectNotice(h.finished[0], created.id, 'completed', SLOT, SLOT + 2_000)
  return created
}

describe('automation run-finished durable lifecycle', () => {
  it('fires onRunFinished exactly once on pending -> dispatched -> completed and ignores later usage updates', async () => {
    const { writer, finished } = setupHarness()

    const created = await writer.createRun(BASE_AUTOMATION, SLOT, 'scheduled')
    expect(finished).toHaveLength(0)

    vi.setSystemTime(SLOT + 1_000)
    await writer.commitRun({ runId: created.id, status: 'dispatched', dispatchedAt: SLOT + 1_000 })
    expect(finished).toHaveLength(0)

    vi.setSystemTime(SLOT + 5_000)
    await writer.commitRun({ runId: created.id, status: 'completed' })
    expect(finished).toHaveLength(1)
    expectNotice(finished[0], created.id, 'completed', SLOT, SLOT + 5_000)

    // Subsequent usage write on an already-final run must not emit again.
    vi.setSystemTime(SLOT + 8_000)
    await writer.commitRun({
      runId: created.id,
      status: 'completed',
      usage: {
        status: 'known',
        provider: 'claude',
        model: 'claude-sonnet',
        inputTokens: 10,
        outputTokens: 5,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningOutputTokens: 0,
        totalTokens: 15,
        estimatedCostUsd: 0.01,
        estimatedCostSource: 'api_equivalent',
        providerSessionId: 'sess-1',
        attribution: 'provider_session_time_window',
        collectedAt: SLOT + 8_000,
        unavailableReason: null,
        unavailableMessage: null
      }
    })
    expect(finished).toHaveLength(1)
  })

  it('survives a flush failure and emits exactly once after the retry flush succeeds', async () => {
    const h = setupHarness()
    const { created } = await startFailedCompletedCommit(h)
    expect(h.finished).toHaveLength(0)

    h.setFlush(okFlush)
    vi.setSystemTime(SLOT + 4_000)
    await h.writer.commitRun({ runId: created.id, status: 'completed' })
    expect(h.finished).toHaveLength(1)
    expectNotice(h.finished[0], created.id, 'completed', SLOT, SLOT + 2_000)
  })

  it('emits for folded repeated skips with the new scheduledFor/finishedAt, but not duplicate skips or active foldEvent', async () => {
    const h = setupHarness()
    const skipped = await createSkippedRun(h)
    expect(h.finished).toHaveLength(1)

    const nextSlot = SLOT + 30 * 60_000
    vi.setSystemTime(nextSlot + 500)
    await h.writer.repeatSkip(BASE_AUTOMATION.id, 'Host offline', nextSlot)
    expect(h.finished).toHaveLength(2)
    expectNotice(h.finished[1], skipped.id, 'skipped_unavailable', nextSlot, nextSlot + 500)

    // Duplicate same-timestamp skip is ignored and must not emit.
    vi.setSystemTime(nextSlot + 900)
    await h.writer.repeatSkip(BASE_AUTOMATION.id, 'Host offline', nextSlot)
    expect(h.finished).toHaveLength(2)

    // Folding an event into an active (non-final) event run must not emit run.finished.
    const eventRun = await h.writer.createRun(
      BASE_AUTOMATION,
      nextSlot + 1_000,
      'event',
      commentEvent('gh:pr:1:ev1', nextSlot + 1_000, 'pr:1')
    )
    await h.writer.commitRun({ runId: eventRun.id, status: 'dispatched' })
    await h.writer.foldEvent(
      BASE_AUTOMATION.id,
      commentEvent('gh:pr:1:ev2', nextSlot + 2_000, 'pr:1')
    )
    expect(h.finished).toHaveLength(2)
  })

  it('delivers finished notice when background persistence recovers after a commitRun flush failure', async () => {
    const h = setupHarness()
    const { created, requiredGeneration } = await startFailedCompletedCommit(h)
    expect(h.finished).toHaveLength(0)
    expect(h.durableWriteListenerCount()).toBe(1)

    h.emitDurableWrite(requiredGeneration - 1)
    expect(h.finished).toHaveLength(0)
    expect(h.durableWriteListenerCount()).toBe(1)

    h.emitDurableWrite(requiredGeneration)
    expect(h.finished).toHaveLength(1)
    expectNotice(h.finished[0], created.id, 'completed', SLOT, SLOT + 2_000)
    expect(h.durableWriteListenerCount()).toBe(0)

    h.emitDurableWrite(requiredGeneration + 1)
    expect(h.finished).toHaveLength(1)
  })

  it('delivers finished notice when background persistence recovers after a repeatSkip flush failure', async () => {
    const h = setupHarness()
    const skipped = await createSkippedRun(h)
    expect(h.finished).toHaveLength(1)

    const nextSlot = SLOT + 30 * 60_000
    const requiredGeneration = await failRepeatSkip(h, nextSlot)
    expect(h.finished).toHaveLength(1)
    expect(h.durableWriteListenerCount()).toBe(1)

    h.emitDurableWrite(requiredGeneration)
    expect(h.finished).toHaveLength(2)
    expectNotice(h.finished[1], skipped.id, 'skipped_unavailable', nextSlot, nextSlot + 500)
    expect(h.durableWriteListenerCount()).toBe(0)

    h.emitDurableWrite(requiredGeneration + 1)
    expect(h.finished).toHaveLength(2)
  })

  it('carries pending finished metadata across a changed replacement write after a failed flush', async () => {
    const h = setupHarness()
    const created = await startFailedPtyCompletion(h)
    const replaced = await finishPtyReplacement(h, created.id)
    expect(h.finished[0]).toEqual({
      run: { ...replaced.run, terminalPtyId: 'pty-1' },
      scheduledFor: SLOT,
      finishedAt: SLOT + 2_000
    })
  })

  it('keeps concurrent cancel flush committed true while delivering completion notice once after failed flush', async () => {
    const h = setupHarness()
    const created = await h.writer.createRun(BASE_AUTOMATION, SLOT, 'scheduled')
    vi.setSystemTime(SLOT + 1_000)
    await h.writer.commitRun({ runId: created.id, status: 'dispatched' })

    let rejectFlush1: (error: Error) => void = () => {}
    let resolveFlush2: () => void = () => {}
    let flushCall = 0
    h.setFlush(() =>
      ++flushCall === 1
        ? new Promise<void>((_, reject) => {
            rejectFlush1 = reject
          })
        : new Promise<void>((resolve) => {
            resolveFlush2 = resolve
          })
    )

    vi.setSystemTime(SLOT + 2_000)
    h.publish.mockClear()
    const completionCommit = h.writer.commitRun({ runId: created.id, status: 'completed' })
    const cancelCommit = h.writer.commitRun({
      runId: created.id,
      status: 'dispatch_failed',
      error: AUTOMATION_RUN_CANCELLED_ERROR,
      cancel: true
    })

    rejectFlush1(new Error('disk busy'))
    await expectFail(completionCommit)
    expect(h.finished).toHaveLength(0)
    expect(h.publish).not.toHaveBeenCalled()

    resolveFlush2()
    const cancelResult = await cancelCommit
    expect(cancelResult.committed).toBe(true)
    expect(h.publish.mock.calls).toEqual([[{ reason: 'run' }]])
    expect(h.finished).toHaveLength(1)
    expectNotice(h.finished[0], created.id, 'completed', SLOT, SLOT + 2_000)
    expect(h.durableWriteListenerCount()).toBe(0)
  })

  it('announces automation changes when background persistence recovers after commitRun or repeatSkip flush failure', async () => {
    const h = setupHarness()
    await recoverFailedCompletion(h)

    h.setFlush(okFlush)
    const skipped = await createSkippedRun(h, SLOT + 10_000)
    expect(h.finished).toHaveLength(2)

    const nextSlot = SLOT + 30 * 60_000
    const requiredSkipGen = await failRepeatSkip(h, nextSlot)
    expect(h.publish).toHaveBeenCalledTimes(0)
    expect(h.finished).toHaveLength(2)

    h.emitDurableWrite(requiredSkipGen)
    expect(h.publish.mock.calls).toEqual([[{ reason: 'run' }]])
    expect(h.finished).toHaveLength(3)
    expectNotice(h.finished[2], skipped.id, 'skipped_unavailable', nextSlot, nextSlot + 500)
  })

  it('returns committed false without flushing or re-emitting when an identical retry runs after background recovery', async () => {
    const h = setupHarness()
    const created = await recoverFailedCompletion(h)

    h.setFlush(okFlush)
    h.flushPendingOrThrowAsync.mockClear()
    h.publish.mockClear()
    vi.setSystemTime(SLOT + 4_000)
    const retry = await h.writer.commitRun({ runId: created.id, status: 'completed' })
    expect(retry.committed).toBe(false)
    expect(h.flushPendingOrThrowAsync).not.toHaveBeenCalled()
    expect(h.publish).not.toHaveBeenCalled()
    expect(h.finished).toHaveLength(1)
  })

  it('waits for a newer generation when profile maintenance prevents writeGeneration from advancing', async () => {
    const h = setupHarness()
    const created = await h.writer.createRun(BASE_AUTOMATION, SLOT, 'scheduled')
    h.setGenerations(5, 5)
    h.setPauseWriteGeneration(true)
    h.setFlush(failFlush('maintenance active'))

    vi.setSystemTime(SLOT + 2_000)
    await expectFail(
      h.writer.commitRun({ runId: created.id, status: 'completed' }),
      'maintenance active'
    )
    expect(h.getWriteGeneration()).toBe(5)
    expect(h.finished).toHaveLength(0)
    expect(h.durableWriteListenerCount()).toBe(1)

    h.emitDurableWrite(5)
    expect(h.finished).toHaveLength(0)
    expect(h.durableWriteListenerCount()).toBe(1)

    h.emitDurableWrite(6)
    expect(h.finished).toHaveLength(1)
    expectNotice(h.finished[0], created.id, 'completed', SLOT, SLOT + 2_000)
    expect(h.durableWriteListenerCount()).toBe(0)

    h.emitDurableWrite(7)
    expect(h.finished).toHaveLength(1)
  })

  it('delivers both distinct folded skip notices in order when a second skip folds before recovery', async () => {
    const h = setupHarness()
    const skipped = await h.writer.createRun(BASE_AUTOMATION, 500, 'event', commentEvent('e0', 500))
    vi.setSystemTime(SLOT + 1_000)
    await h.writer.commitRun({
      runId: skipped.id,
      status: 'skipped_unavailable',
      error: 'Host offline'
    })
    expect(h.finished).toHaveLength(1)

    const e1 = commentEvent('e1', 1_000)
    vi.setSystemTime(SLOT + 2_000)
    h.setFlush(failFlush())
    await expectFail(h.writer.repeatSkip(BASE_AUTOMATION.id, 'Host offline', e1.occurredAt, e1))
    expect(h.finished).toHaveLength(1)

    const e2 = commentEvent('e2', 2_000)
    vi.setSystemTime(SLOT + 3_000)
    h.setFlush(okFlush)
    await h.writer.repeatSkip(BASE_AUTOMATION.id, 'Host offline', e2.occurredAt, e2)

    expect(h.finished).toHaveLength(3)
    expectNotice(h.finished[1], skipped.id, 'skipped_unavailable', 1_000, SLOT + 2_000)
    expectNotice(h.finished[2], skipped.id, 'skipped_unavailable', 2_000, SLOT + 3_000)

    vi.setSystemTime(SLOT + 4_000)
    await h.writer.repeatSkip(BASE_AUTOMATION.id, 'Host offline', e1.occurredAt, e1)
    await h.writer.repeatSkip(BASE_AUTOMATION.id, 'Host offline', e2.occurredAt, e2)
    expect(h.finished).toHaveLength(3)
    expect(h.durableWriteListenerCount()).toBe(0)
  })

  it('delivers the original finish notice even when workspace-name snapshot replaces the row before recovery', async () => {
    const h = setupHarness()
    const created = await startFailedPtyCompletion(h)
    const snapshotted = snapshotAutomationRunWorkspaceDisplayName(
      h.operations,
      { id: 'repo-1::/tmp/repo/wt1', hostId: 'local' },
      'Renamed workspace'
    )
    expect(snapshotted).toBe(1)

    const updated = await finishPtyReplacement(h, created.id)
    expect(updated.run.workspaceDisplayName).toBe('Renamed workspace')
    expectNotice(h.finished[0], created.id, 'completed', SLOT, SLOT + 2_000)
  })

  it('notifies durableWriteListeners in markPrimaryStateWriteDurable and isolates throwing listeners', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const seenFirst: number[] = []
    const seenSecond: number[] = []
    const boom = new Error('listener failed')
    const durableWriteListeners = new Set<(generation: number) => void>([
      (generation) => seenFirst.push(generation),
      () => {
        throw boom
      },
      (generation) => seenSecond.push(generation)
    ])
    const runtime = { lastDurableWriteGeneration: 1, durableWriteListeners }

    markPrimaryStateWriteDurable(runtime, 4)

    expect(runtime.lastDurableWriteGeneration).toBe(4)
    expect(seenFirst).toEqual([4])
    expect(seenSecond).toEqual([4])
    expect(errorSpy).toHaveBeenCalledWith('[store] durable write listener failed:', boom)
  })
})

describe('automation.run.finished capability gating', () => {
  it('delivers only to plugins granted automation:read', async () => {
    const allowedPlugin = makeDiscoveredPlugin('allowed', [{ kind: 'automation:read' }])
    const deniedPlugin = makeDiscoveredPlugin('denied', [{ kind: 'automation:read' }])
    const delivered: { pluginKey: string; event: string; payload: unknown }[] = []

    const payload = {
      automationId: 'auto-1',
      runId: 'run-1',
      trigger: 'manual' as const,
      status: 'completed' as const,
      scheduledFor: SLOT,
      startedAt: SLOT + 100,
      finishedAt: SLOT + 1_000
    }

    deliverPluginEvent({
      event: 'automation.run.finished',
      payload,
      plugins: () => [allowedPlugin, deniedPlugin],
      isRuntimeApproved: () => true,
      grantedCapabilities: (pluginKey) =>
        pluginKey === allowedPlugin.pluginKey ? ['automation:read'] : ['workspace:read'],
      logWarning: () => () => {},
      ensureWorker: async (plugin): Promise<PluginWorkerHandle> => ({
        commands: [],
        invokeCommand: async () => undefined,
        deliverEvent: (event, deliveredPayload) => {
          delivered.push({ pluginKey: plugin.pluginKey, event, payload: deliveredPayload })
        },
        requestFromPanel: async () => undefined,
        runHook: async () => undefined,
        notifyDataChanged: () => undefined,
        lastActivityAt: () => 0,
        inFlightCount: () => 0,
        dispose: async () => undefined,
        kill: () => undefined,
        onExit: () => undefined
      })
    })

    await vi.waitFor(() => expect(delivered).toHaveLength(1))
    expect(delivered).toEqual([
      { pluginKey: allowedPlugin.pluginKey, event: 'automation.run.finished', payload }
    ])
  })
})
