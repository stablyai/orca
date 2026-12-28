// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { activateAndRevealWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { getSpeculativeStructuredAgentSessionReadOwner } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner'
import { resetStructuredAgentSessionReadOwnersForTests } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner-registry'
import type { startStructuredAgentSessionReadTransport } from '@/runtime/native-chat/session-read/structured-agent-session-read-transport'
import type { AgentSessionSubscribeEvent } from '../../../../shared/agent-session/agent-session-wire'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { EMPTY_STRUCTURED_AGENT_SESSION } from '../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { StructuredAgentSessionState } from '../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { OpenPerformanceCountInput } from '../../../../shared/telemetry/schemas/telemetry-open-performance-schemas'
import { beginChatOpen, beginWorkspaceOpen } from './open-timing'

type TransportOptions = Parameters<typeof startStructuredAgentSessionReadTransport>[0]

const transportMock = vi.hoisted((): { current: TransportOptions | null; starts: number } => ({
  current: null,
  starts: 0
}))

vi.mock('@/runtime/native-chat/session-read/structured-agent-session-read-transport', () => ({
  startStructuredAgentSessionReadTransport: (options: TransportOptions) => {
    transportMock.current = options
    transportMock.starts += 1
    return {
      flush: () => {},
      dispose: () => {
        if (transportMock.current === options) {
          transportMock.current = null
        }
      },
      captureHistoryReadGuard: () => () => false
    }
  }
}))

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }
const REAL_OWNER_EFFECTS = {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: transport start only reads settings from AppState.
  getState: () => ({ settings: {} }) as AppState,
  subscribeRetryNow: () => () => {},
  showsReplyText: true
}

function openRealChatPane(sessionId: string) {
  const owner = getSpeculativeStructuredAgentSessionReadOwner(sessionId, LOCAL_TARGET)
  const release = owner.retain()
  const watchOpen = beginChatOpen(sessionId, owner, true, true)
  const deactivate = owner.activate(REAL_OWNER_EFFECTS)
  const stopTiming = watchOpen?.()
  return {
    owner,
    close: () => {
      stopTiming?.()
      deactivate()
      release()
    }
  }
}

function makeReadySnapshot(
  sessionId: string
): Extract<AgentSessionSubscribeEvent, { type: 'snapshot' }> {
  const cursor = { epoch: 'ep-ready', sequence: 1 }
  return {
    type: 'snapshot',
    sessionId,
    fence: 1,
    page: {
      sessionId,
      epoch: 'ep-ready',
      fence: 1,
      direction: 'tail',
      items: [],
      removedItemIds: [],
      submissions: [],
      window: { oldest: cursor, newest: cursor, nextCursor: cursor },
      liveCursor: cursor,
      hasOlder: false,
      hasNewer: false
    }
  }
}

function makeOwner(initial: Partial<StructuredAgentSessionState> = {}) {
  let state: StructuredAgentSessionState = { ...EMPTY_STRUCTURED_AGENT_SESSION, ...initial }
  const listeners = new Set<() => void>()
  return {
    listenerCount: () => listeners.size,
    getSnapshot: () => ({
      state,
      loadingOlder: false,
      olderHistoryGeneration: 0,
      initialHistoryAutoLoad: false,
      current: true
    }),
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    emit: (patch: Partial<StructuredAgentSessionState>) => {
      state = { ...state, ...patch }
      listeners.forEach((listener) => listener())
    }
  }
}

function setVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state })
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('open-timing renderer rules', () => {
  const initialStore = useAppStore.getState()
  let sent: OpenPerformanceCountInput[]
  let now: number
  let rafQueue: FrameRequestCallback[]

  beforeEach(() => {
    vi.useFakeTimers()
    sent = []
    now = 1_000
    rafQueue = []
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      rafQueue[id - 1] = () => {}
    })
    setVisibility('visible')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only exercise the telemetryCountOpen preload method.
    window.api = {
      telemetryCountOpen: (
        count: Parameters<NonNullable<Window['api']['telemetryCountOpen']>>[0]
      ) => sent.push(count)
    } as unknown as Window['api']
  })

  afterEach(() => {
    transportMock.current = null
    transportMock.starts = 0
    resetStructuredAgentSessionReadOwnersForTests()
    vi.restoreAllMocks()
    vi.useRealTimers()
    useAppStore.setState(initialStore, true)
    Reflect.deleteProperty(window, 'api')
  })

  function flushPaint(): void {
    const callbacks = rafQueue.splice(0)
    callbacks.forEach((cb) => cb(now))
    vi.advanceTimersByTime(0)
  }

  it('does nothing at all when telemetryCountOpen is absent', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unsampled windows omit telemetryCountOpen.
    window.api = {} as unknown as Window['api']
    vi.mocked(performance.now).mockClear()
    const owner = makeOwner()
    expect(beginChatOpen('s1', owner, true, true)).toBeUndefined()
    expect(beginWorkspaceOpen('wt-2', undefined, 'user-open')).toBeUndefined()
    expect(performance.now).not.toHaveBeenCalled()
    expect(owner.listenerCount()).toBe(0)
  })

  it('counts cold local chats once after paint, unsubscribes on ready, classifies errors, and drops hidden loads', () => {
    const owner = makeOwner()
    const startA = beginChatOpen('chat-1', owner, true, true)
    expect(startA).toBeDefined()
    owner.emit({ status: 'loading' })
    const stopA = startA!()
    // A second pane on the same in-flight chat does not double-count.
    expect(beginChatOpen('chat-1', owner, true, true)).toBeUndefined()
    expect(beginChatOpen('chat-remote', owner, true, false)).toBeUndefined()
    expect(beginChatOpen('chat-meta', owner, false, true)).toBeUndefined()

    now = 1_250
    owner.emit({ status: 'ready', epoch: 'ep-1' })
    expect(owner.listenerCount()).toBe(0)
    flushPaint()
    stopA()
    expect(sent).toEqual([{ kind: 'chat', band: 'lt_300ms' }])
    // Warm chat already in memory is not counted.
    expect(beginChatOpen('chat-1', owner, true, true)).toBeUndefined()

    // Error classifications and timeout.
    const bad = makeOwner()
    const stopBad = beginChatOpen('chat-bad', bad, true, true)!()
    bad.emit({
      status: 'error',
      readRefusal: {
        code: 'agent_session_journal_unreadable',
        details: { reason: 'journalCorrupt' }
      }
    })
    stopBad()

    const slow = makeOwner()
    const stopSlow = beginChatOpen('chat-slow', slow, true, true)!()
    now += 10_000
    vi.advanceTimersByTime(10_000)
    stopSlow()

    // Ready chat with no frame after 10 s counts as timed_out (even if an overdue frame arrives later); sleep (> 15 s) drops.
    const noFrame = makeOwner()
    const stopNoFrame = beginChatOpen('chat-no-frame', noFrame, true, true)!()
    noFrame.emit({ status: 'ready', epoch: 'ep-nf' })
    now += 12_000
    vi.advanceTimersByTime(10_000)
    flushPaint()
    stopNoFrame()

    const sleptTimer = makeOwner()
    const stopSleptTimer = beginChatOpen('chat-slept-timer', sleptTimer, true, true)!()
    now += 20_000
    vi.advanceTimersByTime(10_000)
    stopSleptTimer()

    const sleptPaint = makeOwner()
    const stopSleptPaint = beginChatOpen('chat-slept-paint', sleptPaint, true, true)!()
    sleptPaint.emit({ status: 'ready', epoch: 'ep-sp' })
    now += 20_000
    flushPaint()
    stopSleptPaint()

    // Hiding mid-load and returning visible before ready/paint drops via the visibilitychange listener.
    const hidden = makeOwner()
    const stopHidden = beginChatOpen('chat-hidden', hidden, true, true)!()
    setVisibility('hidden')
    setVisibility('visible')
    hidden.emit({ status: 'ready', epoch: 'ep-2' })
    flushPaint()
    stopHidden()

    expect(sent).toEqual([
      { kind: 'chat', band: 'lt_300ms' },
      { kind: 'chat_failed', reason: 'unreadable' },
      { kind: 'chat_failed', reason: 'timed_out' },
      { kind: 'chat_failed', reason: 'timed_out' }
    ])
  })

  it('counts user workspace switches with first/repeat, bucket, refusals, superseded drops and stall', () => {
    const wt1 = makeWorktree({ id: 'wt-1', repoId: 'r1' })
    const wt2 = makeWorktree({ id: 'wt-2', repoId: 'r1' })
    useAppStore.setState({
      worktreesByRepo: { r1: [wt1, wt2] },
      folderWorkspaces: [],
      activeWorktreeId: 'wt-1',
      activeWorkspaceExecutionHostId: null,
      activePendingCreationId: null,
      activeView: 'terminal',
      everActivatedWorktreeIds: new Set(['wt-1'])
    })

    // Non-user or same-workspace switches are ignored.
    expect(beginWorkspaceOpen('wt-2', undefined, undefined)).toBeUndefined()
    expect(beginWorkspaceOpen('wt-1', undefined, 'user-open')).toBeUndefined()

    // First switch to wt-2 succeeds.
    const finishFirst = beginWorkspaceOpen('wt-2', undefined, 'user-open')!
    useAppStore.setState({
      activeWorktreeId: 'wt-2',
      everActivatedWorktreeIds: new Set(['wt-1', 'wt-2'])
    })
    finishFirst({ opened: { primaryTabId: null } })
    now = 1_050
    flushPaint()

    // Superseded switch is dropped because wt-2 is active before wt-1 paints.
    const finishSuperseded = beginWorkspaceOpen('wt-1', undefined, 'user-open')!
    useAppStore.setState({ activeWorktreeId: 'wt-1' })
    finishSuperseded({ opened: { primaryTabId: null } })
    useAppStore.setState({ activeWorktreeId: 'wt-2' })
    flushPaint()

    // Repeat switch stalls at >= 10 s whether frame or 10 s timer runs first, while sleep (> 15 s) drops.
    now = 2_000
    const finishStalled = beginWorkspaceOpen('wt-1', undefined, 'user-open')!
    useAppStore.setState({ activeWorktreeId: 'wt-1' })
    finishStalled({ opened: { primaryTabId: null } })
    now = 12_500
    flushPaint()

    now = 13_000
    const finishNoFrame = beginWorkspaceOpen('wt-2', undefined, 'user-open')!
    useAppStore.setState({ activeWorktreeId: 'wt-2' })
    finishNoFrame({ opened: { primaryTabId: null } })
    now = 25_000
    vi.advanceTimersByTime(10_000)
    flushPaint()

    now = 26_000
    const finishSlept = beginWorkspaceOpen('wt-1', undefined, 'user-open')!
    useAppStore.setState({ activeWorktreeId: 'wt-1' })
    finishSlept({ opened: { primaryTabId: null } })
    now = 45_000
    flushPaint()

    // A -> B -> A before a frame counts only the last switch once (using its own start time).
    now = 46_000
    const finishFirstA = beginWorkspaceOpen('wt-2', undefined, 'user-open')!
    useAppStore.setState({ activeWorktreeId: 'wt-2' })
    finishFirstA({ opened: { primaryTabId: null } })
    const finishB = beginWorkspaceOpen('wt-1', undefined, 'user-open')!
    useAppStore.setState({ activeWorktreeId: 'wt-1' })
    finishB({ opened: { primaryTabId: null } })
    now = 46_400
    const finishSecondA = beginWorkspaceOpen('wt-2', undefined, 'user-open')!
    useAppStore.setState({ activeWorktreeId: 'wt-2' })
    finishSecondA({ opened: { primaryTabId: null } })
    now = 46_450
    flushPaint()

    // Refusals: missing and path_blocked count without workspaceCountBucket; owned-by-other-window drops.
    beginWorkspaceOpen('wt-missing', undefined, 'user-open')!({
      refused: { reason: 'workspace-missing', failureNotified: false }
    })
    beginWorkspaceOpen('wt-blocked', undefined, 'user-open')!({
      refused: { reason: 'path-blocked', failureNotified: true }
    })
    beginWorkspaceOpen('wt-other', undefined, 'user-open')!({
      refused: { reason: 'owned-by-other-window', failureNotified: true }
    })

    expect(sent).toEqual([
      { kind: 'workspace', first: true, band: 'lt_100ms', workspaceCountBucket: '1_5' },
      { kind: 'workspace_failed', reason: 'stalled' },
      { kind: 'workspace_failed', reason: 'stalled' },
      { kind: 'workspace', first: false, band: 'lt_100ms', workspaceCountBucket: '1_5' },
      { kind: 'workspace_failed', reason: 'missing' },
      { kind: 'workspace_failed', reason: 'path_blocked' }
    ])
  })

  it('ignores clicking the already-open Git or folder workspace when only one side knows the host', () => {
    const folder = makeFolderWorkspace({ id: 'f1' })
    const folderKey = folderWorkspaceKey('f1')
    useAppStore.setState({
      worktreesByRepo: {
        r1: [makeWorktree({ id: 'wt-1', repoId: 'r1' }), makeWorktree({ id: 'wt-2', repoId: 'r1' })]
      },
      folderWorkspaces: [folder],
      activeRepoId: 'r1',
      activeWorktreeId: 'wt-1',
      activeWorkspaceExecutionHostId: 'local',
      activePendingCreationId: null,
      activeView: 'terminal',
      everActivatedWorktreeIds: new Set(['wt-1'])
    })

    // Git workspace: host-less open (e.g. Back/Forward) followed by local sidebar click is one switch.
    activateAndRevealWorkspaceWithOutcome('wt-2', { navigationIntent: 'user-open' })
    now += 40
    flushPaint()
    activateAndRevealWorkspaceWithOutcome('wt-2', {
      navigationIntent: 'user-open',
      executionHostId: 'local'
    })
    now += 40
    flushPaint()

    // Folder workspace: same sequence counts once, and host-less click on a local-host open ignores too.
    activateAndRevealWorkspaceWithOutcome(folderKey, { navigationIntent: 'user-open' })
    now += 40
    flushPaint()
    activateAndRevealWorkspaceWithOutcome(folderKey, {
      navigationIntent: 'user-open',
      executionHostId: 'local'
    })
    now += 40
    flushPaint()
    useAppStore.setState({ activeWorkspaceExecutionHostId: 'local' })
    expect(beginWorkspaceOpen(folderKey, undefined, 'user-open')).toBeUndefined()
    // Two different known hosts still count as a switch.
    expect(beginWorkspaceOpen(folderKey, 'ssh:remote-1', 'user-open')).toBeDefined()

    expect(sent).toEqual([
      { kind: 'workspace', first: true, band: 'lt_100ms', workspaceCountBucket: '1_5' },
      { kind: 'workspace', first: true, band: 'lt_100ms', workspaceCountBucket: '1_5' }
    ])
  })

  it('counts a failed chat once across split panes and recounts when closed and reopened', () => {
    const pane1 = openRealChatPane('chat-failed-split')
    expect(transportMock.starts).toBe(1)
    now += 200
    transportMock.current!.applyError('corrupt', {
      code: 'agent_session_journal_unreadable',
      details: { reason: 'journalCorrupt' }
    })
    expect(sent).toEqual([{ kind: 'chat_failed', reason: 'unreadable' }])

    // Second pane on the already-failed chat starts no transport and must not recount.
    const pane2 = openRealChatPane('chat-failed-split')
    expect(transportMock.starts).toBe(1)
    expect(sent).toEqual([{ kind: 'chat_failed', reason: 'unreadable' }])

    // Closing both panes while the owner stays retained and reopening starts a real new load (counted when it fails again).
    const holdOwner = pane1.owner.retain()
    pane1.close()
    pane2.close()
    const pane3 = openRealChatPane('chat-failed-split')
    expect(transportMock.starts).toBe(2)
    now += 300
    transportMock.current!.applyError('read failed')
    expect(sent).toEqual([
      { kind: 'chat_failed', reason: 'unreadable' },
      { kind: 'chat_failed', reason: 'read_error' }
    ])

    // Fully closing and reopening starts another real load and counts when it succeeds.
    pane3.close()
    holdOwner()
    const pane4 = openRealChatPane('chat-failed-split')
    expect(transportMock.starts).toBe(3)
    now += 150
    transportMock.current!.applyEvent(makeReadySnapshot('chat-failed-split'), {
      opensSubscription: true
    })
    flushPaint()
    pane4.close()
    expect(sent).toEqual([
      { kind: 'chat_failed', reason: 'unreadable' },
      { kind: 'chat_failed', reason: 'read_error' },
      { kind: 'chat', band: 'lt_300ms' }
    ])
  })

  it('drops read errors arriving past OPEN_STALE_MS while still counting normal errors', () => {
    const normal = openRealChatPane('chat-normal-error')
    now += 500
    transportMock.current!.applyError('read failed')
    normal.close()

    const late = openRealChatPane('chat-late-error')
    now += 20_000
    transportMock.current!.applyError('wake after sleep')
    late.close()

    expect(sent).toEqual([{ kind: 'chat_failed', reason: 'read_error' }])
  })

  it('splits refusal reasons and counts recovery once only while the failed chat stays on screen', () => {
    // Transient journalUnavailable fails once, ignores repeat errors, recovers once on ready, and unsubscribes.
    const transient = openRealChatPane('chat-recover')
    now += 200
    transportMock.current!.applyError('busy', {
      code: 'agent_session_journal_unreadable',
      details: { reason: 'journalUnavailable' }
    })
    now += 750
    transportMock.current!.applyError('still busy', {
      code: 'agent_session_journal_unreadable',
      details: { reason: 'journalUnavailable' }
    })
    now += 750
    transportMock.current!.applyEvent(makeReadySnapshot('chat-recover'), {
      opensSubscription: true
    })
    // Subsequent ready events must not double-count recovery.
    transportMock.current!.applyEvent(makeReadySnapshot('chat-recover'))
    transient.close()

    // A failed chat closed before it becomes ready does not count as recovered.
    const closedEarly = makeOwner()
    const stopClosedEarly = beginChatOpen('chat-disk-full', closedEarly, true, true)!()
    closedEarly.emit({
      status: 'error',
      readRefusal: {
        code: 'agent_session_journal_unreadable',
        details: { reason: 'journalStorageFull' }
      }
    })
    stopClosedEarly()
    expect(closedEarly.listenerCount()).toBe(0)
    closedEarly.emit({ status: 'ready', epoch: 'ep-late' })

    // Missing record vs residual refusal classification.
    const missing = makeOwner()
    const stopMissing = beginChatOpen('chat-missing', missing, true, true)!()
    missing.emit({
      status: 'error',
      readRefusal: {
        code: 'agent_session_identity_required',
        details: { reason: 'recordMissing' }
      }
    })
    stopMissing()

    const other = makeOwner()
    const stopOther = beginChatOpen('chat-other-refusal', other, true, true)!()
    other.emit({
      status: 'error',
      readRefusal: {
        code: 'structured_agent_session_unsupported',
        details: { reason: 'hostDisabled' }
      }
    })
    stopOther()

    expect(sent).toEqual([
      { kind: 'chat_failed', reason: 'journal_unavailable' },
      { kind: 'chat_failed_recovered' },
      { kind: 'chat_failed', reason: 'disk_full' },
      { kind: 'chat_failed', reason: 'record_missing' },
      { kind: 'chat_failed', reason: 'refused' }
    ])
  })
})
