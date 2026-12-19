// Invariant tests for Fix B: write-behind for layout-only commands, ordering, coalescing,
// flush checkpoints (quit, abort-quit, update restart, maintenance, shutdown checkpoint),
// crash-after-reply bounds, failure surfacing, and save-first durability.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Store } from '../store'
import { ProfileStateWriterError } from '../../profile-state/writer/profile-state-writer-errors'
import {
  LAYOUT_WRITE_BEHIND_DEBOUNCE_MS,
  LAYOUT_WRITE_BEHIND_RETRY_MS
} from '../../terminal-topology/layout-command-write-behind'
import { LayoutApplyParams } from '../../../../shared/rpc-contract/workspace-layout/workspace-layout-params'
import {
  createAdversarialHarness,
  deterministicUuid,
  LOCAL_HOST,
  LOCAL_WS,
  REMOTE_HOST,
  REMOTE_WS
} from './durable-mutation-group-commit-adversarial.test-fixture'

describe('layout-only write-behind persistence', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('replies immediately for layout-only edits and coalesces a burst into one ordered disk write', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const harness = await createAdversarialHarness()
    const tab = harness.seedTabs.localTab1
    const baseWrites = harness.authority.captures.length

    // Pause the disk writer: layout-only commands must reply immediately without touching disk.
    const gate = harness.pauseWrite()

    const leafB = deterministicUuid(501)
    const leafC = deterministicUuid(502)
    const s1 = await harness.store.applyLayoutCommand(
      {
        type: 'splitPane',
        workspace: LOCAL_WS,
        tabId: tab.tabId,
        leafId: tab.leafId,
        direction: 'vertical',
        newLeafId: leafB
      },
      [LOCAL_HOST]
    )
    const s2 = await harness.store.applyLayoutCommand(
      {
        type: 'splitPane',
        workspace: LOCAL_WS,
        tabId: tab.tabId,
        leafId: leafB,
        direction: 'horizontal',
        newLeafId: leafC
      },
      [LOCAL_HOST]
    )
    const m1 = await harness.store.applyLayoutCommand(
      {
        type: 'movePane',
        workspace: LOCAL_WS,
        tabId: tab.tabId,
        leafId: leafC,
        targetLeafId: tab.leafId,
        side: 'left'
      },
      [LOCAL_HOST]
    )
    const eq = await harness.store.applyLayoutCommand(
      { type: 'equalizePanes', workspace: LOCAL_WS, tabId: tab.tabId },
      [LOCAL_HOST]
    )
    const resized = await harness.store.applyLayoutCommand(
      {
        type: 'setPaneRatios',
        workspace: LOCAL_WS,
        tabId: tab.tabId,
        ratios: [{ path: '', ratio: 0.4 }]
      },
      [LOCAL_HOST]
    )

    expect(s1.ok && s2.ok && m1.ok && eq.ok && resized.ok).toBe(true)
    // Zero disk writes occurred before the coalescing timer fired.
    expect(harness.authority.captures.length).toBe(baseWrites)
    // Memory and published frames already reflect the final layout.
    const memLayout =
      harness.store.getWorkspaceSession(LOCAL_HOST).terminalLayoutsByTabId[tab.tabId]
    expect(memLayout?.root?.type).toBe('split')

    // Advance past the 150ms coalescing debounce: all 5 edits land in ONE disk write.
    vi.advanceTimersByTime(LAYOUT_WRITE_BEHIND_DEBOUNCE_MS)
    await gate.started.promise
    gate.finish.resolve()
    await harness.store.waitForPendingWrite()

    expect(harness.authority.captures.length).toBe(baseWrites + 1)
    const diskLayout = harness.readDiskState().workspaceSession.terminalLayoutsByTabId[tab.tabId]
    expect(diskLayout).toEqual(memLayout)
  })

  it('preserves strict FIFO ordering across save-first and write-behind commands, and never blocks write-behind on a background flush', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const harness = await createAdversarialHarness()
    const newTabId = 'ordered-tab-1'
    const newLeafA = deterministicUuid(601)
    const newLeafB = deterministicUuid(602)

    // 1. Save-first S1 in flight -> write-behind W1 -> save-first S2 must execute strictly S1 -> W1 -> S2.
    const gateS1 = harness.pauseWrite()
    let w1Settled = false
    const pS1 = harness.store.applyLayoutCommand(
      { type: 'createTerminalTab', workspace: LOCAL_WS, tabId: newTabId, leafId: newLeafA },
      [LOCAL_HOST]
    )
    const pW1 = harness.store
      .applyLayoutCommand(
        {
          type: 'splitPane',
          workspace: LOCAL_WS,
          tabId: newTabId,
          leafId: newLeafA,
          direction: 'vertical',
          newLeafId: newLeafB
        },
        [LOCAL_HOST]
      )
      .then((res) => {
        w1Settled = true
        return res
      })
    const pS2 = harness.store.applyLayoutCommand(
      {
        type: 'renameTab',
        workspace: LOCAL_WS,
        tabId: newTabId,
        kind: 'custom',
        title: 'after-split'
      },
      [LOCAL_HOST]
    )

    await gateS1.started.promise
    await Promise.resolve()
    // W1 must not run ahead of uncommitted S1.
    expect(w1Settled).toBe(false)

    gateS1.finish.resolve()
    const [rS1, rW1, rS2] = await Promise.all([pS1, pW1, pS2])
    expect(rS1.ok).toBe(true)
    expect(rW1.ok).toBe(true)
    expect(rS2.ok).toBe(true)

    // S2 flushed both W1's split and S2's rename atomically to disk.
    const diskAfterS2 = harness.readDiskState().workspaceSession
    expect(diskAfterS2.tabsByWorktree[LOCAL_WS]?.find((t) => t.id === newTabId)?.customTitle).toBe(
      'after-split'
    )
    expect(diskAfterS2.terminalLayoutsByTabId[newTabId]?.root?.type).toBe('split')

    // 2. Background write-behind flush F0 in flight -> W2 replies immediately without waiting for F0,
    //    and F1 runs strictly after F0 completes.
    const leafC = deterministicUuid(603)
    const leafD = deterministicUuid(604)
    await harness.store.applyLayoutCommand(
      {
        type: 'splitPane',
        workspace: LOCAL_WS,
        tabId: newTabId,
        leafId: newLeafB,
        direction: 'horizontal',
        newLeafId: leafC
      },
      [LOCAL_HOST]
    )
    const gateF0 = harness.pauseWrite()
    vi.advanceTimersByTime(LAYOUT_WRITE_BEHIND_DEBOUNCE_MS)
    await gateF0.started.promise

    // While F0 is still paused in the SQLite worker, W2 replies immediately!
    const rW2 = await harness.store.applyLayoutCommand(
      {
        type: 'splitPane',
        workspace: LOCAL_WS,
        tabId: newTabId,
        leafId: leafC,
        direction: 'vertical',
        newLeafId: leafD
      },
      [LOCAL_HOST]
    )
    expect(rW2.ok).toBe(true)

    gateF0.finish.resolve()
    vi.advanceTimersByTime(LAYOUT_WRITE_BEHIND_DEBOUNCE_MS)
    await harness.store.waitForPendingWrite()

    const diskFinal = harness.readDiskState().workspaceSession.terminalLayoutsByTabId[newTabId]
    expect(JSON.stringify(diskFinal?.root)).toContain(leafC)
    expect(JSON.stringify(diskFinal?.root)).toContain(leafD)
  })

  it('keeps save-first commands (create, closeTabs, movePaneToNewTab, window ownership onApplied) waiting for disk', async () => {
    const harness = await createAdversarialHarness()
    const tab = harness.seedTabs.localTab1

    const assertSaveFirst = async (run: () => Promise<unknown>) => {
      const gate = harness.pauseWrite()
      let settled = false
      const promise = run().then((res) => {
        settled = true
        return res
      })
      await gate.started.promise
      await Promise.resolve()
      expect(settled).toBe(false)
      gate.finish.resolve()
      await promise
      expect(settled).toBe(true)
    }

    const createdTabId = 'save-first-tab'
    const createdLeafId = deterministicUuid(701)
    await assertSaveFirst(() =>
      harness.store.applyLayoutCommand(
        {
          type: 'createTerminalTab',
          workspace: LOCAL_WS,
          tabId: createdTabId,
          leafId: createdLeafId
        },
        [LOCAL_HOST]
      )
    )
    await assertSaveFirst(() =>
      harness.store.applyLayoutCommand(
        {
          type: 'renameTab',
          workspace: LOCAL_WS,
          tabId: createdTabId,
          kind: 'custom',
          title: 'hi'
        },
        [LOCAL_HOST]
      )
    )
    // Layout-only command WITH onApplied (window ownership commit) stays save-first!
    const ownedLeaf = deterministicUuid(702)
    await assertSaveFirst(() =>
      harness.store.applyLayoutCommand(
        {
          type: 'splitPane',
          workspace: LOCAL_WS,
          tabId: tab.tabId,
          leafId: tab.leafId,
          direction: 'vertical',
          newLeafId: ownedLeaf
        },
        [LOCAL_HOST],
        { onApplied: () => true }
      )
    )
    // closePane ends a pane's terminal right after reply, so it must stay save-first (M1).
    await assertSaveFirst(() =>
      harness.store.applyLayoutCommand(
        { type: 'closePane', workspace: LOCAL_WS, tabId: tab.tabId, leafId: ownedLeaf },
        [LOCAL_HOST]
      )
    )
    // Paired-server ownership commits pass durable: true on layout.apply, forcing save-first (M2).
    const localGroupId =
      harness.store.getWorkspaceSession(LOCAL_HOST).tabGroups?.[LOCAL_WS]?.[0]?.id
    expect(localGroupId).toBeTruthy()
    const durableSplitGroup = {
      type: 'splitGroup' as const,
      workspace: LOCAL_WS,
      tabId: createdTabId,
      besideGroupId: localGroupId!,
      direction: 'right' as const
    }
    expect(LayoutApplyParams.safeParse({ command: durableSplitGroup, durable: true }).success).toBe(
      true
    )
    await assertSaveFirst(() =>
      harness.store.applyLayoutCommand(durableSplitGroup, [LOCAL_HOST], { durable: true })
    )
    await assertSaveFirst(() =>
      harness.store.applyLayoutCommand(
        { type: 'closeTabs', workspace: LOCAL_WS, tabIds: [createdTabId], force: true },
        [LOCAL_HOST]
      )
    )
    // Cross-partition / cross-workspace move stays save-first.
    await harness.store.applyLayoutCommand(
      {
        type: 'createTerminalTab',
        workspace: REMOTE_WS,
        tabId: 'remote-seed-tab',
        leafId: deterministicUuid(703)
      },
      [REMOTE_HOST]
    )
    const remoteGroupId =
      harness.store.getWorkspaceSession(REMOTE_HOST).tabGroups?.[REMOTE_WS]?.[0]?.id
    expect(remoteGroupId).toBeTruthy()
    await harness.store.applyLayoutCommand(
      {
        type: 'openEditorTab',
        workspace: LOCAL_WS,
        tabId: 'ed-sf',
        fileId: '/tmp/sf.ts',
        contentType: 'editor',
        file: { filePath: '/tmp/sf.ts', relativePath: 'sf.ts', language: 'typescript' }
      },
      [LOCAL_HOST]
    )
    await assertSaveFirst(() =>
      harness.store.moveTabToWorkspaceAcrossPartitions(
        {
          type: 'moveTabToWorkspace',
          workspace: LOCAL_WS,
          toWorkspace: REMOTE_WS,
          tabs: [{ tabId: 'ed-sf', newTabId: 'ed-sf-2', newEntityId: '/tmp/sf.ts' }],
          groupId: remoteGroupId!
        },
        LOCAL_HOST,
        REMOTE_HOST
      )
    )
  })

  it('flushes pending write-behind edits on quit, abort-quit, update restart, shutdown checkpoint, and profile maintenance', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

    // 1. Quit flush (without waiting for the 150ms timer)
    const quitHarness = await createAdversarialHarness()
    const quitLeaf = deterministicUuid(801)
    await quitHarness.store.applyLayoutCommand(
      {
        type: 'splitPane',
        workspace: LOCAL_WS,
        tabId: quitHarness.seedTabs.localTab1.tabId,
        leafId: quitHarness.seedTabs.localTab1.leafId,
        direction: 'vertical',
        newLeafId: quitLeaf
      },
      [LOCAL_HOST]
    )
    expect(
      JSON.stringify(
        quitHarness.readDiskState().workspaceSession.terminalLayoutsByTabId[
          quitHarness.seedTabs.localTab1.tabId
        ]?.root
      )
    ).not.toContain(quitLeaf)
    await quitHarness.store.flushFinalOrThrowAsync()
    expect(
      JSON.stringify(
        quitHarness.readDiskState().workspaceSession.terminalLayoutsByTabId[
          quitHarness.seedTabs.localTab1.tabId
        ]?.root
      )
    ).toContain(quitLeaf)

    // 2. Abort-quit: aborted shutdown checkpoint re-arms write-behind so pending edits still land
    const abortHarness = await createAdversarialHarness()
    const abortLeaf = deterministicUuid(802)
    await abortHarness.store.applyLayoutCommand(
      {
        type: 'splitPane',
        workspace: LOCAL_WS,
        tabId: abortHarness.seedTabs.localTab1.tabId,
        leafId: abortHarness.seedTabs.localTab1.leafId,
        direction: 'vertical',
        newLeafId: abortLeaf
      },
      [LOCAL_HOST]
    )
    abortHarness.store.markQuitPending()
    const aborted = new AbortController()
    aborted.abort()
    await expect(
      abortHarness.store.flushPendingOrThrowAsync({
        signal: aborted.signal,
        drainToStableGeneration: false
      })
    ).rejects.toThrow(/aborted/i)
    abortHarness.store.resumeAfterQuitAborted()
    vi.advanceTimersByTime(LAYOUT_WRITE_BEHIND_DEBOUNCE_MS)
    await abortHarness.store.waitForPendingWrite()
    expect(
      JSON.stringify(
        abortHarness.readDiskState().workspaceSession.terminalLayoutsByTabId[
          abortHarness.seedTabs.localTab1.tabId
        ]?.root
      )
    ).toContain(abortLeaf)

    // 3. Update restart (fullCheckpoint) + shutdown checkpoint + profile maintenance flush immediately
    const checkpointHarness = await createAdversarialHarness()
    const cpLeaf1 = deterministicUuid(803)
    await checkpointHarness.store.applyLayoutCommand(
      {
        type: 'splitPane',
        workspace: LOCAL_WS,
        tabId: checkpointHarness.seedTabs.localTab1.tabId,
        leafId: checkpointHarness.seedTabs.localTab1.leafId,
        direction: 'vertical',
        newLeafId: cpLeaf1
      },
      [LOCAL_HOST]
    )
    await checkpointHarness.store.flushPendingOrThrowAsync({ fullCheckpoint: true })
    expect(
      JSON.stringify(
        checkpointHarness.readDiskState().workspaceSession.terminalLayoutsByTabId[
          checkpointHarness.seedTabs.localTab1.tabId
        ]?.root
      )
    ).toContain(cpLeaf1)

    const cpLeaf2 = deterministicUuid(804)
    await checkpointHarness.store.applyLayoutCommand(
      {
        type: 'splitPane',
        workspace: LOCAL_WS,
        tabId: checkpointHarness.seedTabs.localTab1.tabId,
        leafId: cpLeaf1,
        direction: 'horizontal',
        newLeafId: cpLeaf2
      },
      [LOCAL_HOST]
    )
    Object.assign(checkpointHarness.authority, {
      pauseForMaintenance: async () => ({ resume: async () => {} })
    })
    const maintenance = await checkpointHarness.store.beginProfileMaintenance()
    expect(
      JSON.stringify(
        checkpointHarness.readDiskState().workspaceSession.terminalLayoutsByTabId[
          checkpointHarness.seedTabs.localTab1.tabId
        ]?.root
      )
    ).toContain(cpLeaf2)
    await maintenance.resume()
  })

  it('crash after reply loses at most the unflushed layout-only change and preserves all earlier committed state', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const harness = await createAdversarialHarness()
    const tabId = 'crash-bound-tab'
    const leafA = deterministicUuid(901)
    const leafB = deterministicUuid(902)
    const leafC = deterministicUuid(903)

    // Durable create + flushed split leafB
    await harness.store.applyLayoutCommand(
      { type: 'createTerminalTab', workspace: LOCAL_WS, tabId, leafId: leafA },
      [LOCAL_HOST]
    )
    await harness.store.applyLayoutCommand(
      {
        type: 'splitPane',
        workspace: LOCAL_WS,
        tabId,
        leafId: leafA,
        direction: 'vertical',
        newLeafId: leafB
      },
      [LOCAL_HOST]
    )
    vi.advanceTimersByTime(LAYOUT_WRITE_BEHIND_DEBOUNCE_MS)
    await harness.store.waitForPendingWrite()

    // Unflushed layout-only split leafC replies immediately, then process crashes before 150ms flush.
    const reply = await harness.store.applyLayoutCommand(
      {
        type: 'splitPane',
        workspace: LOCAL_WS,
        tabId,
        leafId: leafB,
        direction: 'horizontal',
        newLeafId: leafC
      },
      [LOCAL_HOST]
    )
    expect(reply.ok).toBe(true)

    // Simulate crash: inspect persisted state on disk (reloaded by a fresh Store) without flushing.
    const persistedJson = harness.authority.readSerializedState()
    const reopened = new Store({ serializedState: persistedJson })
    const recoveredLayout = reopened.getWorkspaceSession(LOCAL_HOST).terminalLayoutsByTabId[tabId]
    expect(recoveredLayout).toBeDefined()
    expect(JSON.stringify(recoveredLayout?.root)).toContain(leafA)
    expect(JSON.stringify(recoveredLayout?.root)).toContain(leafB)
    expect(JSON.stringify(recoveredLayout?.root)).not.toContain(leafC)
  })

  it('surfaces a failed write-behind save and automatically re-arms the retry timer until it persists', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const harness = await createAdversarialHarness()
      const failLeaf = deterministicUuid(950)
      await harness.store.applyLayoutCommand(
        {
          type: 'splitPane',
          workspace: LOCAL_WS,
          tabId: harness.seedTabs.localTab1.tabId,
          leafId: harness.seedTabs.localTab1.leafId,
          direction: 'vertical',
          newLeafId: failLeaf
        },
        [LOCAL_HOST]
      )
      harness.authority.failNextWrite()
      vi.advanceTimersByTime(LAYOUT_WRITE_BEHIND_DEBOUNCE_MS)
      await harness.store.waitForPendingWrite()

      expect(errSpy).toHaveBeenCalledWith('[persistence] Failed to write state:', expect.any(Error))
      // Edit stays in memory, not yet on disk.
      expect(
        JSON.stringify(
          harness.store.getWorkspaceSession(LOCAL_HOST).terminalLayoutsByTabId[
            harness.seedTabs.localTab1.tabId
          ]?.root
        )
      ).toContain(failLeaf)
      expect(
        JSON.stringify(
          harness.readDiskState().workspaceSession.terminalLayoutsByTabId[
            harness.seedTabs.localTab1.tabId
          ]?.root
        )
      ).not.toContain(failLeaf)

      // Without any further edit or manual flush, the re-armed retry timer persists the edit.
      vi.advanceTimersByTime(LAYOUT_WRITE_BEHIND_RETRY_MS)
      await harness.store.waitForPendingWrite()
      expect(
        JSON.stringify(
          harness.readDiskState().workspaceSession.terminalLayoutsByTabId[
            harness.seedTabs.localTab1.tabId
          ]?.root
        )
      ).toContain(failLeaf)
    } finally {
      errSpy.mockRestore()
    }
  })

  it('retries a failed ordinary delayed (default) save until it persists', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const harness = await createAdversarialHarness()
      const nextFontSize = harness.store.getSettings().terminalFontSize + 3
      harness.store.updateSettings({ terminalFontSize: nextFontSize })

      expect(harness.store.getSettings().terminalFontSize).toBe(nextFontSize)
      expect(harness.readDiskState().settings.terminalFontSize).not.toBe(nextFontSize)

      harness.authority.failNextWrite()
      vi.advanceTimersByTime(1_000)
      await harness.store.waitForPendingWrite()

      expect(errSpy).toHaveBeenCalledWith('[persistence] Failed to write state:', expect.any(Error))
      expect(harness.readDiskState().settings.terminalFontSize).not.toBe(nextFontSize)

      // Without another edit or manual flush, the retry timer persists the failed default save.
      vi.advanceTimersByTime(LAYOUT_WRITE_BEHIND_RETRY_MS)
      await harness.store.waitForPendingWrite()
      expect(harness.readDiskState().settings.terminalFontSize).toBe(nextFontSize)
    } finally {
      errSpy.mockRestore()
    }
  })

  it('uses capped exponential backoff on persistent disk failures and resets after recovery', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const harness = await createAdversarialHarness()
      const origWriteDomains = harness.authority.writeSerializedDomains.bind(harness.authority)
      const origWriteComplete = harness.authority.writeCompleteSerializedDomains.bind(
        harness.authority
      )
      let failPersistently = true
      let failedWrites = 0
      harness.authority.writeSerializedDomains = (...args) => {
        if (failPersistently) {
          failedWrites += 1
          return Promise.reject(new Error('disk full'))
        }
        return origWriteDomains(...args)
      }
      harness.authority.writeCompleteSerializedDomains = (...args) => {
        if (failPersistently) {
          failedWrites += 1
          return Promise.reject(new Error('disk full'))
        }
        return origWriteComplete(...args)
      }

      const nextFontSize = harness.store.getSettings().terminalFontSize + 4
      harness.store.updateSettings({ terminalFontSize: nextFontSize })

      // Advance 120 seconds in 1s steps: capped backoff (1s -> 2s -> 4s -> 8s -> 16s -> 30s...)
      // must keep attempts bounded (~8) instead of retrying every second (120 times).
      for (let sec = 0; sec < 120; sec += 1) {
        vi.advanceTimersByTime(1_000)
        await harness.store.waitForPendingWrite()
      }
      expect(failedWrites).toBeGreaterThanOrEqual(5)
      expect(failedWrites).toBeLessThanOrEqual(10)
      expect(harness.readDiskState().settings.terminalFontSize).not.toBe(nextFontSize)

      // Once disk recovers, the next backoff tick persists the edit and resets backoff to 1s.
      failPersistently = false
      vi.advanceTimersByTime(30_000)
      await harness.store.waitForPendingWrite()
      expect(harness.readDiskState().settings.terminalFontSize).toBe(nextFontSize)

      // Next transient failure starts back at LAYOUT_WRITE_BEHIND_RETRY_MS (1s), not 30s.
      const recoveredFontSize = nextFontSize + 1
      harness.store.updateSettings({ terminalFontSize: recoveredFontSize })
      harness.authority.failNextWrite()
      vi.advanceTimersByTime(1_000)
      await harness.store.waitForPendingWrite()
      expect(harness.readDiskState().settings.terminalFontSize).toBe(nextFontSize)

      vi.advanceTimersByTime(LAYOUT_WRITE_BEHIND_RETRY_MS)
      await harness.store.waitForPendingWrite()
      expect(harness.readDiskState().settings.terminalFontSize).toBe(recoveredFontSize)
    } finally {
      errSpy.mockRestore()
    }
  })

  it('admits write-behind edits while a background snapshot is busy, rejects closed writer, and keeps existing-pane reattach on the fast lane', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const harness = await createAdversarialHarness()
    const { tabId, leafId } = harness.seedTabs.localTab1

    // First bind a real PTY to leafId so it is durable on disk.
    const bound = await harness.store.persistPtyBinding(
      {
        worktreeId: LOCAL_WS,
        tabId,
        leafId,
        ptyId: 'pty-reattach-1',
        incarnationId: 'inc-1',
        origin: 'spawn'
      },
      LOCAL_HOST
    )
    expect(bound).toBe(true)

    // Hold a background write-behind flush open and make assertWritable throw profile-state-writer-busy.
    const leafB = deterministicUuid(960)
    await harness.store.applyLayoutCommand(
      {
        type: 'splitPane',
        workspace: LOCAL_WS,
        tabId,
        leafId,
        direction: 'vertical',
        newLeafId: leafB
      },
      [LOCAL_HOST]
    )
    // Existing pane reattach after layout-only write-behind must take the 0-write fast lane.
    const capturesBeforeReattach = harness.authority.captures.length
    const reattached = await harness.store.persistPtyBinding(
      {
        worktreeId: LOCAL_WS,
        tabId,
        leafId,
        ptyId: 'pty-reattach-1',
        incarnationId: 'inc-1',
        origin: 'reattach'
      },
      LOCAL_HOST
    )
    expect(reattached).toBe(true)
    expect(harness.authority.captures.length).toBe(capturesBeforeReattach)

    // Trigger the background flush and simulate the worker being busy while another split arrives.
    const gate = harness.pauseWrite()
    vi.advanceTimersByTime(LAYOUT_WRITE_BEHIND_DEBOUNCE_MS)
    await gate.started.promise
    const origAssertWritable = harness.authority.assertWritable.bind(harness.authority)
    harness.authority.assertWritable = () => {
      throw new ProfileStateWriterError(
        'profile-state-writer-busy',
        'Await the active profile state command before dispatching another snapshot',
        'known-failure'
      )
    }
    const leafC = deterministicUuid(961)
    const duringBusy = await harness.store.applyLayoutCommand(
      {
        type: 'splitPane',
        workspace: LOCAL_WS,
        tabId,
        leafId: leafB,
        direction: 'horizontal',
        newLeafId: leafC
      },
      [LOCAL_HOST]
    )
    expect(duringBusy.ok).toBe(true)

    // A closed writer must still reject immediately.
    harness.authority.assertWritable = () => {
      throw new ProfileStateWriterError(
        'profile-state-writer-closed',
        'Profile state writer is closing',
        'known-failure'
      )
    }
    await expect(
      harness.store.applyLayoutCommand({ type: 'equalizePanes', workspace: LOCAL_WS, tabId }, [
        LOCAL_HOST
      ])
    ).rejects.toThrow('Profile state writer is closing')

    harness.authority.assertWritable = origAssertWritable
    gate.finish.resolve()
    await harness.store.waitForPendingWrite()
    vi.advanceTimersByTime(LAYOUT_WRITE_BEHIND_DEBOUNCE_MS)
    await harness.store.waitForPendingWrite()
    expect(
      JSON.stringify(harness.readDiskState().workspaceSession.terminalLayoutsByTabId[tabId]?.root)
    ).toContain(leafC)
  })
})
