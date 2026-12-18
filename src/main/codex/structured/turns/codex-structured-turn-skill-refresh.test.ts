import { afterEach, describe, expect, it, vi } from 'vitest'
import { StructuredAgentSessionInputNotAdmitted } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { CodexBackgroundTaskTracker } from '../background-work/codex-background-task-tracker'
import { CodexSkillReport } from '../catalog/codex-structured-skill-report'
import { CodexPromptRegistry } from '../prompts/codex-prompt-registry'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { createCodexDispatchEchoes } from './codex-structured-dispatch-echo'
import {
  createCodexDispatchSkillRefresh,
  prepareCodexMessageDispatch,
  turnInputFor
} from './codex-structured-message-options'
import { createCodexTurnOpenWaits } from './codex-structured-turn-open-wait'
import { admitCodexTurnPermission } from './codex-structured-turn-permission'
import { steerCodexTurn } from './codex-structured-turn-steer'

const WORKSPACE = '/tmp/codex-skills-workspace'
const KEPT = { name: 'kept-skill', path: '/skills/kept/SKILL.md' }
const OTHER = { name: 'other-skill', path: '/skills/other/SKILL.md' }

const picked = {
  kind: 'message' as const,
  role: 'user' as const,
  blocks: [{ type: 'text' as const, text: 'Run $kept-skill' }],
  skills: [KEPT]
}
const plain = {
  kind: 'message' as const,
  role: 'user' as const,
  blocks: [{ type: 'text' as const, text: 'plain message' }]
}
const keptItem = { type: 'skill', name: KEPT.name, path: KEPT.path }

function skillsReply(skills: readonly { name: string; path: string }[]) {
  return { data: [{ cwd: WORKSPACE, skills: skills.map((s) => ({ ...s, enabled: true })) }] }
}

/** A live report whose skills/list answers from `list()`, counting calls. */
function liveReport(list: () => Promise<unknown>) {
  const calls = { count: 0 }
  const report = new CodexSkillReport({
    connection: {
      request: () => {
        calls.count += 1
        return list()
      }
    },
    cwd: WORKSPACE,
    sessionId: 's-turn',
    isCurrent: () => true,
    publish: () => {}
  })
  return { report, calls }
}

function session(
  skillReport: CodexSkillReport,
  request: CodexSession['connection']['request'] = async () => ({})
): CodexSession {
  return {
    connection: {
      pid: 1,
      closed: false,
      request,
      notify: () => {},
      respond: () => true,
      respondWithError: () => {},
      close: async () => true
    },
    permissions: {
      acquiredMode: 'auto',
      appliedMode: 'auto',
      launchSandboxIntact: true,
      acquiredSandbox: {
        type: 'workspaceWrite',
        writableRoots: [WORKSPACE],
        networkAccess: false,
        excludeTmpdirEnvVar: false,
        excludeSlashTmp: false
      },
      cwd: WORKSPACE
    },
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
    skillReport
  }
}

describe('picked-skill refresh at the Codex write boundary', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('refreshes at turn/start admission after Auto prep, retrying only newer skills/changed generations', async () => {
    let failing = false
    const { report, calls } = liveReport(async () => {
      if (failing) {
        throw new Error('temporary skills/list failure')
      }
      return skillsReply([KEPT, OTHER])
    })
    await report.refresh()
    calls.count = 0
    const host = session(report)

    // Two unrelated skill edits land between admissions; each newer generation is refreshed once.
    let admits = 0
    let written: Record<string, unknown>[] = []
    await admitCodexTurnPermission(
      host,
      async (enqueue) => {
        admits += 1
        if (admits === 2 || admits === 3) {
          report.markStale()
        }
        return enqueue('auto', false, picked)
      },
      (_permission, body) => {
        written = turnInputFor(host, body ?? picked)
        return { kind: 'sent', response: Promise.resolve('started') }
      },
      undefined,
      createCodexDispatchSkillRefresh(host, picked, undefined)
    )
    expect(admits).toBe(4)
    expect(calls.count).toBe(2)
    expect(written).toContainEqual(keptItem)

    // A failed refresh of the current generation is not retried: the turn writes plain $name text.
    failing = true
    report.markStale()
    admits = 0
    await admitCodexTurnPermission(
      host,
      async (enqueue) => {
        admits += 1
        return enqueue('auto', false, picked)
      },
      (_permission, body) => {
        written = turnInputFor(host, body ?? picked)
        return { kind: 'sent', response: Promise.resolve('started') }
      },
      undefined,
      createCodexDispatchSkillRefresh(host, picked, undefined)
    )
    expect(admits).toBe(3)
    expect(calls.count).toBe(3)
    expect(written).not.toContainEqual(expect.objectContaining({ type: 'skill' }))

    // Plain messages never refresh, even while the report is stale.
    await admitCodexTurnPermission(
      host,
      async (enqueue) => enqueue('auto', false, plain),
      () => ({ kind: 'sent', response: Promise.resolve('started') }),
      undefined,
      createCodexDispatchSkillRefresh(host, plain, undefined)
    )
    expect(calls.count).toBe(3)
  })

  it('shares one 3 s discovery budget across preparation and admission', async () => {
    vi.useFakeTimers()
    const hung = Promise.withResolvers<unknown>()
    const { report, calls } = liveReport(() => hung.promise)
    const host = session(report)
    report.markStale()

    const preparing = prepareCodexMessageDispatch(
      host,
      { sessionId: 's-turn', fence: 1, clientMessageId: 'm-budget', body: picked },
      () => true
    )
    await vi.advanceTimersByTimeAsync(3_000)
    const prepared = await preparing
    expect(calls.count).toBe(1)
    expect(report.isPending()).toBe(true)

    // Admission inherits the spent deadline, so it writes at once without another wait.
    let written: Record<string, unknown>[] | null = null
    await admitCodexTurnPermission(
      host,
      async (enqueue) => enqueue('auto', false, picked),
      (_permission, body) => {
        written = turnInputFor(host, body ?? picked)
        return { kind: 'sent', response: Promise.resolve('started') }
      },
      undefined,
      prepared.skillRefresh
    )
    expect(written).not.toBeNull()
    expect(written).not.toContainEqual(expect.objectContaining({ type: 'skill' }))
    expect(calls.count).toBe(1)

    hung.resolve(skillsReply([KEPT]))
    await vi.waitFor(() => expect(report.isPending()).toBe(false))

    // An initially fresh report spends 0 ms in preparation, leaving its 3 s budget for late invalidation.
    const late = liveReport(async () => skillsReply([KEPT]))
    await late.report.refresh()
    late.calls.count = 0
    const lateHost = session(late.report)
    const preparedLate = await prepareCodexMessageDispatch(
      lateHost,
      { sessionId: 's-turn', fence: 1, clientMessageId: 'm-late', body: picked },
      () => true
    )
    expect(late.calls.count).toBe(0)
    await vi.advanceTimersByTimeAsync(5_000)
    late.report.markStale()
    let lateWritten: Record<string, unknown>[] = []
    await admitCodexTurnPermission(
      lateHost,
      async (enqueue) => enqueue('auto', false, picked),
      (_permission, body) => {
        lateWritten = turnInputFor(lateHost, body ?? picked)
        return { kind: 'sent', response: Promise.resolve('started') }
      },
      undefined,
      preparedLate.skillRefresh
    )
    expect(late.calls.count).toBe(1)
    expect(lateWritten).toContainEqual(keptItem)
  })

  it('refreshes picked skills at the steer write boundary and withdraws on abort', async () => {
    let hold: PromiseWithResolvers<unknown> | null = null
    const { report, calls } = liveReport(async () =>
      hold ? await hold.promise : skillsReply([KEPT, OTHER])
    )
    await report.refresh()
    calls.count = 0
    const steers: unknown[] = []
    const host = session(report, async (method, params) => {
      if (method === 'turn/steer') {
        steers.push(params?.input)
      }
      return { turnId: 'turn-1' }
    })

    // An unrelated skill edit after preparation no longer drops the still-installed picked skill.
    host.dispatchEchoes.arm('m-steer')
    report.markStale()
    await steerCodexTurn(host, 'turn-1', {
      clientMessageId: 'm-steer',
      body: picked,
      skillRefresh: createCodexDispatchSkillRefresh(host, picked, undefined)
    })
    expect(calls.count).toBe(1)
    expect(steers).toEqual([expect.arrayContaining([keptItem])])

    // Plain steers never refresh.
    host.dispatchEchoes.arm('m-plain')
    report.markStale()
    await steerCodexTurn(host, 'turn-1', {
      clientMessageId: 'm-plain',
      body: plain,
      skillRefresh: createCodexDispatchSkillRefresh(host, plain, undefined)
    })
    expect(calls.count).toBe(1)

    // Stop during the boundary refresh proves nothing was written.
    hold = Promise.withResolvers()
    const stop = new AbortController()
    host.dispatchEchoes.arm('m-abort')
    const steering = steerCodexTurn(host, 'turn-1', {
      clientMessageId: 'm-abort',
      body: picked,
      signal: stop.signal,
      skillRefresh: createCodexDispatchSkillRefresh(host, picked, stop.signal)
    }).catch((error: unknown) => error)
    await vi.waitFor(() => expect(calls.count).toBe(2))
    stop.abort()
    expect(await steering).toBeInstanceOf(StructuredAgentSessionInputNotAdmitted)
    expect(steers).toHaveLength(2)
    hold.resolve(skillsReply([KEPT]))
    await vi.waitFor(() => expect(report.isPending()).toBe(false))

    // If a non-targeted turn aborts or completes during boundary refresh, steer returns null without writing.
    const activeTurnIds = new Set(['turn-1'])
    const abortedTurnIds = new Set<string>()
    const steerHost: CodexSession = { ...host, activeTurnIds, abortedTurnIds }
    hold = Promise.withResolvers()
    report.markStale()
    steerHost.dispatchEchoes.arm('m-late-abort')
    const lateAbort = steerCodexTurn(steerHost, 'turn-1', {
      clientMessageId: 'm-late-abort',
      body: picked,
      skillRefresh: createCodexDispatchSkillRefresh(steerHost, picked, undefined)
    })
    await vi.waitFor(() => expect(calls.count).toBe(3))
    abortedTurnIds.add('turn-1')
    hold.resolve(skillsReply([KEPT]))
    expect(await lateAbort).toBeNull()
    expect(steers).toHaveLength(2)
    await vi.waitFor(() => expect(report.isPending()).toBe(false))

    hold = Promise.withResolvers()
    report.markStale()
    steerHost.dispatchEchoes.arm('m-late-end')
    abortedTurnIds.clear()
    const lateEnd = steerCodexTurn(steerHost, 'turn-1', {
      clientMessageId: 'm-late-end',
      body: picked,
      skillRefresh: createCodexDispatchSkillRefresh(steerHost, picked, undefined)
    })
    await vi.waitFor(() => expect(calls.count).toBe(4))
    activeTurnIds.delete('turn-1')
    hold.resolve(skillsReply([KEPT]))
    expect(await lateEnd).toBeNull()
    expect(steers).toHaveLength(2)
    await vi.waitFor(() => expect(report.isPending()).toBe(false))
  })

  it('records the generation attempted during mid-flight invalidation and stops a cancelled send from starting follow-up refreshes', async () => {
    // 1. Mid-flight G -> G+1 where G+1 fails records G+1 as tried so admission does not retry it.
    let mode: 'hold-then-fail' | 'fail' | 'ok' = 'hold-then-fail'
    const deferredFirst = Promise.withResolvers<unknown>()
    let held: PromiseWithResolvers<unknown> | null = deferredFirst
    const { report, calls } = liveReport(async () => {
      if (mode === 'hold-then-fail' && held) {
        const d = held
        held = null
        mode = 'fail'
        return await d.promise
      }
      if (mode === 'fail') {
        throw new Error('G+1 failure')
      }
      return skillsReply([KEPT])
    })
    const host = session(report)
    report.markStale() // G = 1

    const preparing = prepareCodexMessageDispatch(
      host,
      { sessionId: 's-turn', fence: 1, clientMessageId: 'm-gen', body: picked },
      () => true
    )
    await vi.waitFor(() => expect(calls.count).toBe(1))
    report.markStale() // G = 2 while G = 1 is in flight
    deferredFirst.resolve(skillsReply([KEPT]))
    const prepared = await preparing
    expect(calls.count).toBe(2) // Tried G = 1 and G = 2; G = 2 failed.

    let written: Record<string, unknown>[] = []
    await admitCodexTurnPermission(
      host,
      async (enqueue) => enqueue('auto', false, picked),
      (_permission, body) => {
        written = turnInputFor(host, body ?? picked)
        return { kind: 'sent', response: Promise.resolve('started') }
      },
      undefined,
      prepared.skillRefresh
    )
    // Must not re-attempt G = 2.
    expect(calls.count).toBe(2)
    expect(written).not.toContainEqual(expect.objectContaining({ type: 'skill' }))

    // A later G = 3 after preparation still refreshes once.
    mode = 'ok'
    report.markStale()
    await admitCodexTurnPermission(
      host,
      async (enqueue) => enqueue('auto', false, picked),
      (_permission, body) => {
        written = turnInputFor(host, body ?? picked)
        return { kind: 'sent', response: Promise.resolve('started') }
      },
      undefined,
      prepared.skillRefresh
    )
    expect(calls.count).toBe(3)
    expect(written).toContainEqual(keptItem)

    // 2. Aborting the sole picked-skill send stops its demand loop from starting another forced list.
    const heldAbort = Promise.withResolvers<unknown>()
    let abortCalls = 0
    const abortReport = new CodexSkillReport({
      connection: {
        request: () => {
          abortCalls += 1
          return abortCalls === 1 ? heldAbort.promise : Promise.resolve(skillsReply([KEPT]))
        }
      },
      cwd: WORKSPACE,
      sessionId: 's-abort-demand',
      isCurrent: () => true,
      publish: () => {}
    })
    const abortHost = session(abortReport)
    abortReport.markStale() // G = 1
    const ac = new AbortController()
    const abortedPrep = prepareCodexMessageDispatch(
      abortHost,
      {
        sessionId: 's-abort-demand',
        fence: 1,
        clientMessageId: 'm-abort-demand',
        body: picked,
        signal: ac.signal
      },
      () => true
    ).catch((error: unknown) => error)

    await vi.waitFor(() => expect(abortCalls).toBe(1))
    abortReport.markStale() // G = 2 arrives while G = 1 is in flight
    ac.abort()
    expect(await abortedPrep).toBeInstanceOf(StructuredAgentSessionInputNotAdmitted)

    // Resolving G = 1 must not start G = 2 because the cancelled send was the only waiter.
    heldAbort.resolve(skillsReply([KEPT]))
    await Promise.resolve()
    await Promise.resolve()
    expect(abortCalls).toBe(1)
    expect(abortReport.isStale()).toBe(true)

    // A non-aborted waiter can still refresh G = 2 cleanly.
    await abortReport.ensureFresh()
    expect(abortCalls).toBe(2)
    expect(abortReport.isStale()).toBe(false)
  })
})
