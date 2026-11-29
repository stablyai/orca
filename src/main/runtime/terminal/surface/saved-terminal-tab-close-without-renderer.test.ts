import { describe, expect, it } from 'vitest'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { buildHeadlessMobileSessionTerminalTabs } from './mobile-session-terminal-projection'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import {
  CANARY_LEAF_ID,
  CANARY_PTY_ID,
  CANARY_TAB_ID,
  LEAF_ID,
  PTY_ID,
  INCARNATION_ID,
  SIBLING_INCARNATION_ID,
  SIBLING_LEAF_ID,
  SIBLING_PTY_ID,
  TAB_ID,
  WORKTREE_ID
} from '../../__fixtures__/orca-runtime-terminal-close-continuity-state-fixture'
import {
  createHarness,
  type CloseContinuityHarness
} from '../../__fixtures__/orca-runtime-terminal-close-continuity-fixtures'

/** CLI/headless path: PTY-backed tab without a paired-viewer surface. */
async function headlessPtyTab(): Promise<CloseContinuityHarness> {
  const harness = await createHarness({ registerPtyBacked: true, includeCanary: true })
  await harness.syncFixtureTabWithoutLeaf()
  harness.setVerifiedStopResult(true)
  return harness
}

function recoveredHandle(harness: CloseContinuityHarness): string {
  const handle = harness.runtime.resolveTerminalHandleByProcessIncarnation(
    `${PTY_ID}:${INCARNATION_ID}`,
    JSON.stringify({ kind: 'local', hostId: 'local' })
  )
  if (!handle) {
    throw new Error('fixture incarnation did not resolve')
  }
  return handle
}

/** What a CLI-created terminal publishes on its own, before any viewer has listed the saved tabs. */
type PtyBackedPublisher = {
  getOrCreatePtyWorktreeRecord(ptyId: string): RuntimePtyWorktreeRecord | null
  publishPtyBackedMobileSessionTerminal(
    worktreeId: string,
    pty: RuntimePtyWorktreeRecord,
    args: { tabId: string; leafId: string; title: string | null; activate: boolean }
  ): void
}

function publishOtherTerminalFirst(harness: CloseContinuityHarness): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both members exist on the runtime; they are protected, and the test drives the same publication terminal creation uses.
  const runtime = harness.runtime as unknown as PtyBackedPublisher
  const pty = runtime.getOrCreatePtyWorktreeRecord(CANARY_PTY_ID)
  if (!pty) {
    throw new Error('fixture canary PTY is not registered')
  }
  runtime.publishPtyBackedMobileSessionTerminal(WORKTREE_ID, pty, {
    tabId: CANARY_TAB_ID,
    leafId: CANARY_LEAF_ID,
    title: null,
    activate: true
  })
}

describe('closing a saved terminal tab on a host without a renderer tab', () => {
  it.each(['before writer', 'during flush'] as const)(
    'retires the same saved tab first published %s',
    async (publicationTiming) => {
      const harness = await headlessPtyTab()
      await harness.syncEmptyGraph()
      const session = harness.getSession()
      const tabs = buildHeadlessMobileSessionTerminalTabs(
        WORKTREE_ID,
        session.tabsByWorktree[WORKTREE_ID]!,
        session
      )
      const publish = () =>
        harness.runtime.syncWindowGraph(1, {
          tabs: [],
          leaves: [],
          mobileSessionTabs: [
            {
              worktree: WORKTREE_ID,
              publicationEpoch: 'renderer:late-close',
              snapshotVersion: 1,
              activeGroupId: null,
              activeTabId: tabs[0]!.id,
              activeTabType: 'terminal',
              tabs
            }
          ]
        })
      if (publicationTiming === 'during flush') {
        harness.flushOrThrow.mockImplementationOnce(publish)
      }
      const close = harness.runtime.closeTerminal(recoveredHandle(harness))
      if (publicationTiming === 'before writer') {
        publish()
      }

      await expect(close).resolves.toMatchObject({ tabId: TAB_ID, ptyKilled: true })

      expect(harness.getSession().terminalLayoutsByTabId[TAB_ID]).toBeUndefined()
      expect(harness.stopAndWait).toHaveBeenCalledExactlyOnceWith(PTY_ID, expect.anything())
      const after = await harness.runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)
      expect(after.tabs.map((tab) => tab.type === 'terminal' && tab.parentTabId)).toEqual([
        CANARY_TAB_ID
      ])
      expect(after.retiredTerminalSurfaces).toEqual(
        expect.arrayContaining([expect.objectContaining({ parentTabId: TAB_ID, leafId: LEAF_ID })])
      )
    }
  )

  it('retires the saved tab when recovery closes by incarnation before tabs are listed', async () => {
    const harness = await headlessPtyTab()
    await harness.syncEmptyGraph()
    const paneKey = makePaneKey(TAB_ID, LEAF_ID)
    harness.editSession((session) => ({
      ...session,
      sleepingAgentSessionsByPaneKey: {
        [paneKey]: {
          paneKey,
          tabId: TAB_ID,
          worktreeId: WORKTREE_ID,
          agent: 'codex',
          providerSession: { key: 'session_id', id: 'fixture-resume' },
          prompt: '',
          state: 'done',
          capturedAt: 1,
          updatedAt: 1
        }
      }
    }))

    await expect(harness.runtime.closeTerminal(recoveredHandle(harness))).resolves.toMatchObject({
      ptyKilled: true
    })

    expect(harness.getSession().tabsByWorktree[WORKTREE_ID]?.map((tab) => tab.id)).toEqual([
      CANARY_TAB_ID
    ])
    expect(harness.getSession().terminalLayoutsByTabId[TAB_ID]).toBeUndefined()
    expect(harness.getSession().sleepingAgentSessionsByPaneKey?.[paneKey]).toBeUndefined()
    expect(harness.getSession().closedTerminalTabTombstonesByTabId?.[TAB_ID]).toBeDefined()
    expect(harness.flushOrThrow.mock.invocationCallOrder[0]).toBeLessThan(
      harness.stopAndWait.mock.invocationCallOrder[0]!
    )
    expect(harness.stopAndWait).toHaveBeenCalledExactlyOnceWith(PTY_ID, expect.anything())
  })

  it('retires the saved tab through a handle listed before any viewer publishes it', async () => {
    const harness = await headlessPtyTab()
    await harness.syncEmptyGraph()
    const listed = (await harness.runtime.listTerminals(`id:${WORKTREE_ID}`)).terminals.find(
      (terminal) => terminal.ptyId === PTY_ID
    )

    await expect(harness.runtime.closeTerminal(listed!.handle)).resolves.toMatchObject({
      tabId: TAB_ID,
      ptyKilled: true
    })

    expect(harness.getSession().terminalLayoutsByTabId[TAB_ID]).toBeUndefined()
    expect(harness.getSession().closedTerminalTabTombstonesByTabId?.[TAB_ID]).toBeDefined()
    expect(harness.flushOrThrow.mock.invocationCallOrder[0]).toBeLessThan(
      harness.stopAndWait.mock.invocationCallOrder[0]!
    )
  })

  it('closes only the recovered pane of a saved split and keeps its sibling', async () => {
    const harness = await headlessPtyTab()
    await harness.syncSplitFixtureGraph()
    harness.runtime.registerPty(SIBLING_PTY_ID, WORKTREE_ID, null, {
      tabId: TAB_ID,
      leafId: SIBLING_LEAF_ID,
      incarnationId: SIBLING_INCARNATION_ID
    })
    await harness.syncEmptyGraph()

    await expect(harness.runtime.closeTerminal(recoveredHandle(harness))).resolves.toMatchObject({
      ptyKilled: true
    })

    const layout = harness.getSession().terminalLayoutsByTabId[TAB_ID]
    expect(layout?.ptyIdsByLeafId).toEqual({ [SIBLING_LEAF_ID]: SIBLING_PTY_ID })
    expect(harness.getSession().closedTerminalTabTombstonesByTabId?.[TAB_ID]).toBeUndefined()
    expect(harness.stopAndWait).toHaveBeenCalledExactlyOnceWith(PTY_ID, expect.anything())
  })

  it.each([
    ['replacement', 'nothing'],
    ['missing', 'nothing'],
    ['replacement', 'another terminal'],
    ['missing', 'another terminal'],
    ['replacement', 'listed tabs'],
    ['missing', 'listed tabs']
  ] as const)(
    'preserves saved membership with a %s incarnation after %s published first',
    async (incarnation, publishedFirst) => {
      const harness = await headlessPtyTab()
      await harness.syncEmptyGraph()
      if (incarnation === 'replacement') {
        harness.replacePersistedIncarnation('replacement-incarnation')
      } else {
        harness.editSession((session) => ({ ...session, terminalPtyIncarnationsByPaneKey: {} }))
      }
      if (publishedFirst === 'another terminal') {
        publishOtherTerminalFirst(harness)
      } else if (publishedFirst === 'listed tabs') {
        await harness.runtime.listMobileSessionTabs(`id:${WORKTREE_ID}`)
      }
      const before = harness.getSession()

      await harness.runtime.closeTerminal(recoveredHandle(harness))

      expect(harness.getSession()).toEqual(before)
      expect(harness.flushOrThrow).not.toHaveBeenCalled()
      expect(harness.stopAndWait).toHaveBeenCalledExactlyOnceWith(PTY_ID, expect.anything())
    }
  )

  it('refuses a pinned saved tab before stopping its process', async () => {
    const harness = await headlessPtyTab()
    await harness.syncEmptyGraph()
    harness.editSession((session) => ({
      ...session,
      tabsByWorktree: {
        ...session.tabsByWorktree,
        [WORKTREE_ID]: session.tabsByWorktree[WORKTREE_ID]!.map((tab) => ({
          ...tab,
          isPinned: true
        }))
      }
    }))

    await expect(harness.runtime.closeTerminal(recoveredHandle(harness))).rejects.toThrow(
      'terminal_tab_pinned'
    )

    expect(harness.stopAndWait).not.toHaveBeenCalled()
    expect(harness.kill).not.toHaveBeenCalled()
  })

  it('refuses replacement of the saved tab while its close awaits the writer', async () => {
    const harness = await headlessPtyTab()
    await harness.syncEmptyGraph()
    const close = harness.runtime.closeTerminal(recoveredHandle(harness))
    harness.replacePersistedIncarnation('replacement-incarnation')
    const replaced = harness.getSession()

    // The durable close re-resolves its PTY authority at commit, as it does for a published tab.
    await expect(close).rejects.toThrow('terminal_handle_stale')

    expect(harness.getSession()).toEqual(replaced)
    expect(harness.flushOrThrow).not.toHaveBeenCalled()
    expect(harness.stopAndWait).not.toHaveBeenCalled()
    expect(harness.kill).not.toHaveBeenCalled()
  })

  it('retires the saved tab when another terminal was published first', async () => {
    const harness = await headlessPtyTab()
    await harness.syncEmptyGraph()
    publishOtherTerminalFirst(harness)

    await expect(harness.runtime.closeTerminal(recoveredHandle(harness))).resolves.toMatchObject({
      tabId: TAB_ID,
      ptyKilled: true
    })

    expect(harness.getSession().terminalLayoutsByTabId[TAB_ID]).toBeUndefined()
    expect(harness.getSession().terminalLayoutsByTabId[CANARY_TAB_ID]).toBeDefined()
  })

  it('keeps the saved tab and its process when the session is unavailable at commit', async () => {
    const harness = await headlessPtyTab()
    await harness.syncEmptyGraph()
    const close = harness.runtime.closeTerminal(recoveredHandle(harness))
    harness.makeSessionUnavailable()

    await expect(close).rejects.toThrow('workspace_session_unavailable')

    expect(harness.getSession().terminalLayoutsByTabId[TAB_ID]).toBeDefined()
    expect(harness.stopAndWait).not.toHaveBeenCalled()
    expect(harness.kill).not.toHaveBeenCalled()
  })

  it('keeps the saved tab and its process when a close is retried while the session is unavailable', async () => {
    const harness = await headlessPtyTab()
    await harness.syncEmptyGraph()
    const first = harness.runtime.closeTerminal(recoveredHandle(harness))
    harness.makeSessionUnavailable()
    await expect(first).rejects.toThrow('workspace_session_unavailable')

    // The first attempt already hydrated the saved tab; the retry must still treat it as host-built.
    await expect(harness.runtime.closeTerminal(recoveredHandle(harness))).rejects.toThrow(
      'workspace_session_unavailable'
    )

    expect(harness.getSession().terminalLayoutsByTabId[TAB_ID]).toBeDefined()
    expect(harness.stopAndWait).not.toHaveBeenCalled()
    expect(harness.kill).not.toHaveBeenCalled()
  })

  it('still stops a published surface when the session is unavailable at commit', async () => {
    const harness = await createHarness({ registerPtyBacked: true, publishMobileSurface: true })
    harness.setVerifiedStopResult(true)
    await harness.syncEmptyGraph()
    const close = harness.runtime.closeTerminal(recoveredHandle(harness))
    harness.makeSessionUnavailable()

    await expect(close).resolves.toMatchObject({ tabId: TAB_ID, ptyKilled: true })
    expect(harness.stopAndWait).toHaveBeenCalledExactlyOnceWith(PTY_ID, expect.anything())
  })

  it('does not stop a replacement process registered during the durable flush', async () => {
    const harness = await headlessPtyTab()
    await harness.syncEmptyGraph()
    harness.flushOrThrow.mockImplementationOnce(() => {
      harness.runtime.registerPty(PTY_ID, WORKTREE_ID, null, {
        tabId: TAB_ID,
        leafId: LEAF_ID,
        incarnationId: 'replacement-incarnation'
      })
    })

    await expect(harness.runtime.closeTerminal(recoveredHandle(harness))).rejects.toThrow(
      'terminal_pane_owner_changed'
    )

    expect(harness.stopAndWait).not.toHaveBeenCalled()
    expect(harness.kill).not.toHaveBeenCalled()
  })
})
