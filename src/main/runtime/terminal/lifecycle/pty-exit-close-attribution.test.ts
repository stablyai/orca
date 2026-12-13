import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { setActiveSink } from '../../../observability/tracer'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { withDurableRuntimeStore } from '../../construction/test-context/runtime-durable-store-fixture'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { resolveHostId } from '../../../persistence/loading-store/workspace-sessions/session-host-partitions'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { closeTabFirst, registerBoundPty } from '../layout/bind-first-pane.test-fixture'
import {
  resolveExitedPtyTerminalHandle,
  withTerminalCloseAttribution
} from '../../rpc/terminal/terminal-close-attribution'

const LEAF = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

type RecordedSpan = { name: string; kind?: string; attributes: Record<string, unknown> }

function collectSpans(): RecordedSpan[] {
  const spans: RecordedSpan[] = []
  setActiveSink({
    push(record) {
      if (
        typeof record === 'object' &&
        record !== null &&
        'name' in record &&
        typeof record.name === 'string' &&
        'attributes' in record &&
        typeof record.attributes === 'object' &&
        record.attributes !== null
      ) {
        spans.push({
          name: record.name,
          ...('kind' in record && typeof record.kind === 'string' ? { kind: record.kind } : {}),
          attributes: Object.fromEntries(Object.entries(record.attributes))
        })
      }
    },
    flush() {},
    close() {}
  })
  return spans
}

describe('terminal close attribution on process exit', () => {
  let db: OrchestrationDb
  let runtime: OrcaRuntimeService
  let spans: RecordedSpan[]
  let session: WorkspaceSessionState
  let failWorkspaceWrites: boolean
  let leafSeq: number

  function nextLeafId(): string {
    leafSeq += 1
    return `11111111-1111-4111-8111-${String(leafSeq).padStart(12, '0')}`
  }

  function bindPersistedPane(args: {
    ptyId: string
    tabId: string
    leafId?: string
    terminalHandle?: string
    incarnationId: string
  }): string {
    const leafId = args.leafId ?? nextLeafId()
    registerBoundPty(runtime, args.ptyId, 'wt', null, {
      tabId: args.tabId,
      leafId,
      ...(args.terminalHandle ? { terminalHandle: args.terminalHandle } : {}),
      incarnationId: args.incarnationId
    })
    return leafId
  }

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    spans = collectSpans()
    session = getDefaultWorkspaceSession()
    failWorkspaceWrites = false
    leafSeq = 0
    const writeListeners = new Set<
      Parameters<NonNullable<RuntimeStore['onWorkspaceSessionWritten']>>[0]
    >()
    const store = withDurableRuntimeStore(
      partialRuntimeStore({
        getWorkspaceSession: () => session,
        setWorkspaceSession: (next: WorkspaceSessionState, hostId?: string) => {
          if (failWorkspaceWrites) {
            throw new Error('profile write blocked')
          }
          session = next
          const resolved = resolveHostId(hostId)
          for (const listener of writeListeners) {
            listener(resolved)
          }
        },
        onWorkspaceSessionWritten: (listener) => {
          writeListeners.add(listener)
          return () => {
            writeListeners.delete(listener)
          }
        },
        flushOrThrow: () => undefined
      })
    )
    runtime = new OrcaRuntimeService(store)
    runtime.setOrchestrationDb(db)
    bindPersistedPane({
      ptyId: 'pty-plugin',
      tabId: 'tab_plugin',
      leafId: LEAF,
      terminalHandle: 'term_plugin',
      incarnationId: 'inc-1'
    })
  })

  afterEach(() => {
    setActiveSink(null)
    db.close()
  })

  it('records a terminal.close attribution span when a terminal process exits and tears down its pane', async () => {
    expect(session.terminalLayoutsByTabId.tab_plugin?.ptyIdsByLeafId?.[LEAF]).toBe('pty-plugin')

    await runtime.onPtyExit('pty-plugin', 0, 'inc-1', {
      providerExitObserved: true,
      cause: { kind: 'exited', exitCode: 0 }
    })

    expect(session.terminalLayoutsByTabId.tab_plugin).toBeUndefined()
    expect(session.tabsByWorktree.wt ?? []).toHaveLength(0)
    expect(spans).toHaveLength(1)
    expect(spans[0]).toMatchObject({
      name: 'terminal.close',
      kind: 'internal',
      attributes: {
        attribution: 'terminal-close',
        origin: 'process-exit',
        targetKind: 'terminal',
        terminal: 'term_plugin',
        ptyId: 'pty-plugin',
        tabId: 'tab_plugin',
        worktreeId: 'wt',
        decision: 'allowed',
        outcome: 'succeeded',
        ptyKilled: false,
        closeReason: 'exited',
        exitCode: 0,
        exitCause: 'exited',
        retiredSurfaces: 1
      }
    })
  })

  it('preserves signal provenance when the process tree is terminated by a signal', async () => {
    await runtime.onPtyExit('pty-plugin', 0, 'inc-1', {
      providerExitObserved: true,
      cause: { kind: 'signaled', signal: 15 }
    })

    expect(session.terminalLayoutsByTabId.tab_plugin).toBeUndefined()
    expect(spans).toHaveLength(1)
    expect(spans[0]).toMatchObject({
      name: 'terminal.close',
      attributes: {
        attribution: 'terminal-close',
        origin: 'process-exit',
        terminal: 'term_plugin',
        closeReason: 'exited',
        exitCode: 0,
        exitCause: 'signaled',
        exitSignal: 15,
        ptyKilled: false,
        retiredSurfaces: 1
      }
    })
  })

  it('does not emit a close span when no pane is actually removed (paneless exit, rebound leaf, or failed write)', async () => {
    // Truly paneless PTY and an absent-from-persistence PTY (only bumps topology revision).
    runtime.registerPty('pty-paneless', 'wt', null)
    await runtime.onPtyExit('pty-paneless', 0, undefined, {
      providerExitObserved: true,
      cause: { kind: 'exited', exitCode: 0 }
    })
    bindPersistedPane({
      ptyId: 'pty-unpersisted',
      tabId: 'tab_absent',
      terminalHandle: 'term_absent',
      incarnationId: 'inc-absent'
    })
    closeTabFirst(runtime, { worktreeId: 'wt', tabId: 'tab_absent' })
    await runtime.onPtyExit('pty-unpersisted', 0, 'inc-absent', {
      providerExitObserved: true,
      cause: { kind: 'exited', exitCode: 0 }
    })
    expect(spans).toHaveLength(0)

    // Leaf is now owned by pty-new; stale pty-old exit is rejected by persistence and leaves layout intact.
    const reboundLeaf = bindPersistedPane({
      ptyId: 'pty-old',
      tabId: 'tab_rebound',
      terminalHandle: 'term_old',
      incarnationId: 'inc-old'
    })
    bindPersistedPane({
      ptyId: 'pty-new',
      tabId: 'tab_rebound',
      leafId: reboundLeaf,
      terminalHandle: 'term_new',
      incarnationId: 'inc-new'
    })
    await runtime.onPtyExit('pty-old', 0, 'inc-old', {
      providerExitObserved: true,
      cause: { kind: 'exited', exitCode: 0 }
    })
    expect(session.terminalLayoutsByTabId.tab_rebound?.ptyIdsByLeafId?.[reboundLeaf]).toBe(
      'pty-new'
    )
    expect(spans).toHaveLength(0)

    // Persistence write throws with no mobile snapshot removal -> never falsely attribute teardown success.
    failWorkspaceWrites = true
    await runtime.onPtyExit('pty-plugin', 0, 'inc-1', {
      providerExitObserved: true,
      cause: { kind: 'exited', exitCode: 0 }
    })
    expect(session.terminalLayoutsByTabId.tab_plugin?.ptyIdsByLeafId?.[LEAF]).toBe('pty-plugin')
    expect(spans).toHaveLength(0)
  })

  it('excludes unpersisted surfaces from close spans even when mobile snapshot fallback removes them', async () => {
    runtime.storeMobileSessionSnapshot('wt', {
      worktree: 'wt',
      activeGroupId: null,
      activeTabId: 'tab_plugin',
      activeTabType: 'terminal',
      publicationEpoch: 'window:1',
      tabs: [
        {
          id: 'tab_plugin',
          type: 'terminal',
          title: 'Terminal',
          isActive: true,
          ptyId: 'pty-plugin',
          parentTabId: 'tab_plugin',
          leafId: LEAF,
          parentLayout: {
            root: { type: 'leaf', leafId: LEAF },
            activeLeafId: LEAF,
            expandedLeafId: null,
            ptyIdsByLeafId: { [LEAF]: 'pty-plugin' }
          }
        }
      ],
      snapshotVersion: 1
    })

    const storeSnapshotSpy = vi.spyOn(runtime, 'storeMobileSessionSnapshot')
    failWorkspaceWrites = true
    await runtime.onPtyExit('pty-plugin', 0, 'inc-1', {
      providerExitObserved: true,
      cause: { kind: 'exited', exitCode: 0 }
    })

    // Persisted workspace layout rejected the write while mobile snapshot fallback still cleared the surface.
    expect(session.terminalLayoutsByTabId.tab_plugin?.ptyIdsByLeafId?.[LEAF]).toBe('pty-plugin')
    expect(storeSnapshotSpy).toHaveBeenCalledTimes(1)
    expect(storeSnapshotSpy.mock.calls[0]?.[1].tabs).toHaveLength(0)
    expect(spans).toHaveLength(0)
  })

  it('resolves exited PTY handles lazily without scanning records on the fast path', () => {
    const findHandleForPtyRecord = vi.fn(() => 'term_record')
    const baseArgs = {
      runtimeId: 'rt-1',
      ptyId: 'pty-fast',
      incarnationId: 'inc-fast',
      removedSurfaces: [{ parentTabId: 'tab_fast', leafId: LEAF }],
      handles: new Map([
        ['term_direct', { runtimeId: 'rt-1', ptyId: 'pty-fast' }],
        ['term_retained', { runtimeId: 'rt-1', ptyId: 'pty-fast' }],
        ['term_record', { runtimeId: 'rt-1', ptyId: 'pty-fast' }]
      ]),
      handleByLeafKey: new Map<string, string>(),
      leaves: new Map<string, { ptyId: string | null }>(),
      findHandleForPtyRecord,
      getLeafKey: (tabId: string, leafId: string) => `${tabId}:${leafId}`
    }

    expect(
      resolveExitedPtyTerminalHandle({
        ...baseArgs,
        handleByPtyId: new Map([['pty-fast', 'term_direct']]),
        handleByPtyIncarnation: new Map()
      })
    ).toBe('term_direct')
    expect(findHandleForPtyRecord).not.toHaveBeenCalled()

    expect(
      resolveExitedPtyTerminalHandle({
        ...baseArgs,
        handleByPtyId: new Map(),
        handleByPtyIncarnation: new Map([
          ['pty-fast', { handle: 'term_retained', incarnationId: 'inc-fast' }]
        ])
      })
    ).toBe('term_retained')
    expect(findHandleForPtyRecord).not.toHaveBeenCalled()

    expect(
      resolveExitedPtyTerminalHandle({
        ...baseArgs,
        handleByPtyId: new Map(),
        handleByPtyIncarnation: new Map()
      })
    ).toBe('term_record')
    expect(findHandleForPtyRecord).toHaveBeenCalledTimes(1)

    // When the exiting PTY has no own handle and the removed leaf now belongs to a replacement PTY, omit terminal.
    expect(
      resolveExitedPtyTerminalHandle({
        ...baseArgs,
        handles: new Map([['term_replacement', { runtimeId: 'rt-1', ptyId: 'pty-replacement' }]]),
        handleByPtyId: new Map(),
        handleByPtyIncarnation: new Map(),
        handleByLeafKey: new Map([[`tab_fast:${LEAF}`, 'term_replacement']]),
        leaves: new Map([[`tab_fast:${LEAF}`, { ptyId: 'pty-replacement' }]]),
        findHandleForPtyRecord: () => null
      })
    ).toBeUndefined()
  })

  it('never leaks a replacement terminal handle into an exiting predecessor trace or retirement proof', async () => {
    // Case 1: issue a leaf handle for pty-a, rebind the same tab/leaf to pty-b with a new handle, then exit pty-a.
    const sharedLeaf = bindPersistedPane({
      ptyId: 'pty-a',
      tabId: 'tab_shared',
      incarnationId: 'inc-a'
    })
    await runtime.syncWindowGraph(1, {
      tabs: [
        {
          tabId: 'tab_shared',
          worktreeId: 'wt',
          title: 'Terminal',
          activeLeafId: sharedLeaf,
          layout: null
        }
      ],
      leaves: [
        {
          worktreeId: 'wt',
          tabId: 'tab_shared',
          leafId: sharedLeaf,
          ptyId: 'pty-a',
          paneRuntimeId: 1
        }
      ]
    })
    const issuedA = (await runtime.listTerminals('id:wt')).terminals.find(
      (entry) => entry.tabId === 'tab_shared'
    )?.handle
    expect(issuedA).toBeTruthy()
    runtime.storeMobileSessionSnapshot('wt', {
      worktree: 'wt',
      activeGroupId: null,
      activeTabId: 'tab_shared',
      activeTabType: 'terminal',
      publicationEpoch: 'window:1',
      tabs: [
        {
          id: 'tab_shared',
          type: 'terminal',
          title: 'Terminal',
          isActive: true,
          ptyId: 'pty-a',
          parentTabId: 'tab_shared',
          leafId: sharedLeaf,
          parentLayout: {
            root: { type: 'leaf', leafId: sharedLeaf },
            activeLeafId: sharedLeaf,
            expandedLeafId: null,
            ptyIdsByLeafId: { [sharedLeaf]: 'pty-a' }
          }
        }
      ],
      snapshotVersion: 1
    })
    // Rebind the same tab_shared:sharedLeaf in the window graph to pty-b and issue a fresh handle for pty-b.
    bindPersistedPane({
      ptyId: 'pty-b',
      tabId: 'tab_other_b',
      terminalHandle: 'term_b',
      incarnationId: 'inc-b'
    })
    await runtime.syncWindowGraph(1, {
      tabs: [
        {
          tabId: 'tab_shared',
          worktreeId: 'wt',
          title: 'Terminal',
          activeLeafId: sharedLeaf,
          layout: null
        }
      ],
      leaves: [
        {
          worktreeId: 'wt',
          tabId: 'tab_shared',
          leafId: sharedLeaf,
          ptyId: 'pty-b',
          paneRuntimeId: 2
        }
      ]
    })
    expect(issuedA).not.toBe('term_b')

    await runtime.onPtyExit('pty-a', 0, 'inc-a', {
      providerExitObserved: true,
      cause: { kind: 'exited', exitCode: 0 }
    })

    expect(spans).toHaveLength(1)
    expect(spans[0].attributes.ptyId).toBe('pty-a')
    expect(spans[0].attributes.terminal).toBe(issuedA)
    expect(spans[0].attributes.terminal).not.toBe('term_b')
    const snapshotAfterA = await runtime.listMobileSessionTabs('id:wt')
    expect(
      (snapshotAfterA.retiredTerminalSurfaces ?? []).map((proof) => proof.terminal)
    ).not.toContain('term_b')

    // Case 2: predecessor pty-a2 has no own handle at all while leaf now belongs to pty-b2 (term_b2) -> omit terminal.
    const leaf2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    bindPersistedPane({
      ptyId: 'pty-a2',
      tabId: 'tab_shared2',
      leafId: leaf2,
      incarnationId: 'inc-a2'
    })
    bindPersistedPane({
      ptyId: 'pty-b2',
      tabId: 'tab_other_b2',
      terminalHandle: 'term_b2',
      incarnationId: 'inc-b2'
    })
    await runtime.syncWindowGraph(1, {
      tabs: [
        {
          tabId: 'tab_shared2',
          worktreeId: 'wt',
          title: 'Terminal',
          activeLeafId: leaf2,
          layout: null
        }
      ],
      leaves: [
        { worktreeId: 'wt', tabId: 'tab_shared2', leafId: leaf2, ptyId: 'pty-b2', paneRuntimeId: 3 }
      ]
    })

    await runtime.onPtyExit('pty-a2', 0, 'inc-a2', {
      providerExitObserved: true,
      cause: { kind: 'exited', exitCode: 0 }
    })

    expect(spans).toHaveLength(2)
    expect(spans[1].attributes.ptyId).toBe('pty-a2')
    expect(spans[1].attributes.terminal).not.toBe('term_b2')
  })

  it('does not attribute upstream operator_close or unobserved exits as natural process exits', async () => {
    await runtime.onPtyExit('pty-plugin', 0, 'inc-1', {
      providerExitObserved: true,
      cause: { kind: 'operator_close' }
    })
    expect(spans).toHaveLength(0)

    bindPersistedPane({
      ptyId: 'pty-unobserved',
      tabId: 'tab_unobserved',
      terminalHandle: 'term_unobserved',
      incarnationId: 'inc-unobserved'
    })
    await runtime.onPtyExit('pty-unobserved', -1, 'inc-unobserved', {
      providerExitObserved: true,
      cause: { kind: 'unknown', reason: 'stop_unverified' }
    })
    expect(spans).toHaveLength(0)
  })

  it('does not emit duplicate or false process-exit close spans on explicit stop, replay, sleep, host loss, or respawn', async () => {
    runtime.markPtyStopRequested('pty-plugin')
    await runtime.onPtyExit('pty-plugin', 0, 'inc-1', {
      providerExitObserved: true,
      cause: { kind: 'exited', exitCode: 0 }
    })
    // Replayed exit for the same incarnation after stopRequested was spent must also stay quiet.
    await runtime.onPtyExit('pty-plugin', 0, 'inc-1', {
      providerExitObserved: true,
      cause: { kind: 'exited', exitCode: 0 }
    })
    expect(spans).toHaveLength(0)

    bindPersistedPane({
      ptyId: 'pty-sleep',
      tabId: 'tab_sleep',
      terminalHandle: 'term_sleep',
      incarnationId: 'inc-sleep'
    })
    runtime.intentionalPtyStops.mark('pty-sleep', 'reversible', 'inc-sleep')
    await runtime.onPtyExit('pty-sleep', 0, 'inc-sleep', {
      providerExitObserved: true,
      cause: { kind: 'exited', exitCode: 0 }
    })
    expect(spans).toHaveLength(0)

    bindPersistedPane({
      ptyId: 'pty-lost',
      tabId: 'tab_lost',
      terminalHandle: 'term_lost',
      incarnationId: 'inc-lost'
    })
    await runtime.onPtyExit('pty-lost', -1, 'inc-lost', {
      providerExitObserved: true,
      hostLost: true,
      cause: { kind: 'unknown', reason: 'host_lost' }
    })
    expect(spans).toHaveLength(0)

    bindPersistedPane({
      ptyId: 'pty-respawn',
      tabId: 'tab_respawn',
      terminalHandle: 'term_respawn',
      incarnationId: 'inc-respawn'
    })
    await runtime.onPtyExit('pty-respawn', 0, 'inc-respawn', {
      providerExitObserved: true,
      paneRespawning: true,
      cause: { kind: 'exited', exitCode: 0 }
    })
    expect(spans).toHaveLength(0)
  })

  it('suppresses close spans for main-retained panes while still attributing real teardowns', async () => {
    // 1. Untouched fresh single pane exiting 0 -> kept by main -> 0 spans.
    const freshLeaf = bindPersistedPane({
      ptyId: 'pty-fresh-keep',
      tabId: 'tab_fresh_keep',
      terminalHandle: 'term_fresh_keep',
      incarnationId: 'inc-fk'
    })
    runtime.terminalRunFacts.recordSpawnCommit({ id: 'pty-fresh-keep', incarnationId: 'inc-fk' })
    await runtime.onPtyExit('pty-fresh-keep', 0, 'inc-fk', {
      providerExitObserved: true,
      cause: { kind: 'exited', exitCode: 0 }
    })
    expect(session.terminalLayoutsByTabId.tab_fresh_keep?.ptyIdsByLeafId?.[freshLeaf]).toBe(
      'pty-fresh-keep'
    )
    expect(spans).toHaveLength(0)

    // 2. Non-zero exit -> kept by main for diagnostics -> 0 spans.
    const nonzeroLeaf = bindPersistedPane({
      ptyId: 'pty-nonzero',
      tabId: 'tab_nonzero',
      terminalHandle: 'term_nonzero',
      incarnationId: 'inc-nz'
    })
    await runtime.onPtyExit('pty-nonzero', 1, 'inc-nz', {
      providerExitObserved: true,
      cause: { kind: 'exited', exitCode: 1 }
    })
    expect(session.terminalLayoutsByTabId.tab_nonzero?.ptyIdsByLeafId?.[nonzeroLeaf]).toBe(
      'pty-nonzero'
    )
    expect(spans).toHaveLength(0)

    // 3. Visible newborn split pane with no input and no output -> kept by main -> 0 spans.
    bindPersistedPane({
      ptyId: 'pty-split-sib',
      tabId: 'tab_split',
      terminalHandle: 'term_split_sib',
      incarnationId: 'inc-ss'
    })
    const splitNewLeaf = bindPersistedPane({
      ptyId: 'pty-split-new',
      tabId: 'tab_split',
      terminalHandle: 'term_split_new',
      incarnationId: 'inc-sn'
    })
    runtime.terminalRunFacts.recordSpawnCommit({ id: 'pty-split-new', incarnationId: 'inc-sn' })
    await runtime.onPtyExit('pty-split-new', 0, 'inc-sn', {
      providerExitObserved: true,
      viewShown: true,
      cause: { kind: 'exited', exitCode: 0 }
    })
    expect(session.terminalLayoutsByTabId.tab_split?.ptyIdsByLeafId?.[splitNewLeaf]).toBe(
      'pty-split-new'
    )
    expect(spans).toHaveLength(0)

    // 4. Fresh single pane where user typed input -> closed by main -> 1 span.
    bindPersistedPane({
      ptyId: 'pty-typed',
      tabId: 'tab_typed',
      terminalHandle: 'term_typed',
      incarnationId: 'inc-ty'
    })
    runtime.terminalRunFacts.recordSpawnCommit({ id: 'pty-typed', incarnationId: 'inc-ty' })
    runtime.terminalRunFacts.recordInput('pty-typed', 'driving', 'exit\r')
    await runtime.onPtyExit('pty-typed', 0, 'inc-ty', {
      providerExitObserved: true,
      cause: { kind: 'exited', exitCode: 0 }
    })
    expect(session.terminalLayoutsByTabId.tab_typed).toBeUndefined()
    expect(spans).toHaveLength(1)
    expect(spans[0].attributes).toMatchObject({
      terminal: 'term_typed',
      exitCode: 0,
      closeReason: 'exited'
    })

    // 5. Reattached single pane exiting 0 -> closed by main -> 1 span.
    bindPersistedPane({
      ptyId: 'pty-reattach',
      tabId: 'tab_reattach',
      terminalHandle: 'term_reattach',
      incarnationId: 'inc-ra'
    })
    runtime.terminalRunFacts.recordSpawnCommit({
      id: 'pty-reattach',
      incarnationId: 'inc-ra',
      isReattach: true
    })
    await runtime.onPtyExit('pty-reattach', 0, 'inc-ra', {
      providerExitObserved: true,
      cause: { kind: 'exited', exitCode: 0 }
    })
    expect(session.terminalLayoutsByTabId.tab_reattach).toBeUndefined()
    expect(spans).toHaveLength(2)
    expect(spans[1].attributes).toMatchObject({
      terminal: 'term_reattach',
      exitCode: 0,
      closeReason: 'exited'
    })

    // 6. Visible split pane with output exiting 0 -> closed by main -> 1 span.
    bindPersistedPane({
      ptyId: 'pty-split-out-sib',
      tabId: 'tab_split_out',
      terminalHandle: 'term_split_out_sib',
      incarnationId: 'inc-sos'
    })
    const splitOutLeaf = bindPersistedPane({
      ptyId: 'pty-split-out',
      tabId: 'tab_split_out',
      terminalHandle: 'term_split_out',
      incarnationId: 'inc-so'
    })
    runtime.terminalRunFacts.recordSpawnCommit({ id: 'pty-split-out', incarnationId: 'inc-so' })
    runtime.onPtyData('pty-split-out', 'done\n', 1_700_000_000_000)
    await runtime.onPtyExit('pty-split-out', 0, 'inc-so', {
      providerExitObserved: true,
      viewShown: true,
      cause: { kind: 'exited', exitCode: 0 }
    })
    expect(
      session.terminalLayoutsByTabId.tab_split_out?.ptyIdsByLeafId?.[splitOutLeaf]
    ).toBeUndefined()
    expect(spans).toHaveLength(3)
    expect(spans[2].attributes).toMatchObject({
      terminal: 'term_split_out',
      exitCode: 0,
      closeReason: 'exited'
    })
  })

  it('marks explicit RPC terminal closes with closeReason closed', async () => {
    await withTerminalCloseAttribution(
      'terminal.close',
      {
        runtime,
        clientKind: undefined,
        pairedDeviceId: undefined,
        connectionId: undefined,
        requestId: 'req-1'
      },
      'terminal',
      'term_explicit',
      async () => ({
        handle: 'term_explicit',
        tabId: 'tab_explicit',
        ptyKilled: true,
        closeMode: 'tab'
      })
    )

    expect(spans).toHaveLength(1)
    expect(spans[0]).toMatchObject({
      name: 'terminal.close',
      kind: 'client',
      attributes: {
        attribution: 'terminal-close',
        origin: 'in-process',
        terminal: 'term_explicit',
        tabId: 'tab_explicit',
        ptyKilled: true,
        closeReason: 'closed',
        closeMode: 'tab'
      }
    })
  })
})
