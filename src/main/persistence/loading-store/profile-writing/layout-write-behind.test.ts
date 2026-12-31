// Invariant tests for Fix B: write-behind for layout-only commands, ordering, coalescing,
// flush checkpoints (quit, abort-quit, update restart, maintenance, shutdown checkpoint),
// crash-after-reply bounds, failure surfacing, and save-first durability.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Store } from '../store'
import {
  LAYOUT_WRITE_BEHIND_DEBOUNCE_MS,
  LAYOUT_WRITE_BEHIND_RETRY_MS
} from '../../terminal-topology/layout-command-write-behind'
import {
  createAdversarialHarness,
  deterministicUuid,
  LOCAL_HOST,
  LOCAL_WS
} from './durable-mutation-group-commit-adversarial.test-fixture'

describe('layout-only write-behind persistence', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('starts an unchanged pane during a background snapshot but waits for a save-first change', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { store, seedTabs, pauseWrite } = await createAdversarialHarness()
    const { tabId, leafId } = seedTabs.localTab1
    const paneKey = `${tabId}:${leafId}`
    const starts: string[] = []
    const start = () =>
      store.applyLayoutCommand({ type: 'startPane', workspace: LOCAL_WS, paneKey }, [LOCAL_HOST], {
        onEffects: (effects) => starts.push(...effects.startPaneKeys)
      })

    await store.applyLayoutCommand({
      type: 'splitPane',
      workspace: LOCAL_WS,
      tabId,
      leafId,
      direction: 'vertical',
      newLeafId: deterministicUuid(603)
    })
    const snapshot = pauseWrite()
    vi.advanceTimersByTime(LAYOUT_WRITE_BEHIND_DEBOUNCE_MS)
    await snapshot.started.promise
    const first = start()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(starts).toEqual([paneKey])
    expect((await first).ok).toBe(true)
    snapshot.finish.resolve()

    const save = pauseWrite()
    const rename = store.applyLayoutCommand({
      type: 'renameTab',
      workspace: LOCAL_WS,
      tabId,
      kind: 'custom',
      title: 'renamed'
    })
    await save.started.promise
    const second = start()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(starts).toEqual([paneKey])
    save.finish.resolve()
    expect((await rename).ok).toBe(true)
    expect((await second).ok).toBe(true)
    expect(starts).toEqual([paneKey, paneKey])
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
    await harness.store.parts.scheduling.waitForPendingWrite()

    const diskFinal = harness.readDiskState().workspaceSession.terminalLayoutsByTabId[newTabId]
    expect(JSON.stringify(diskFinal?.root)).toContain(leafC)
    expect(JSON.stringify(diskFinal?.root)).toContain(leafD)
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
    await abortHarness.store.parts.scheduling.waitForPendingWrite()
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
    await harness.store.parts.scheduling.waitForPendingWrite()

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
      await harness.store.parts.scheduling.waitForPendingWrite()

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
      await harness.store.parts.scheduling.waitForPendingWrite()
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
})
