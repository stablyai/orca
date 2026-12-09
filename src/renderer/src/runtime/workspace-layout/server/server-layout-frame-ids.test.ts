import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServerLayoutFrameTranslator } from './server-layout-frame-ids'
import { provideServerLayoutApplyRoutes } from './server-layout-apply-routes'
import { serverLayoutApplyFor } from './server-layout-apply'
import { ownedEditorFileId } from '../../../../../shared/workspace-session/workspace-session-pane-ownership'
import { applyLayoutCommand } from '../../../../../shared/workspace-layout/workspace-layout-commands'
import type { WorkspaceLayoutModel } from '../../../../../shared/workspace-layout/workspace-layout-model'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'

vi.mock('../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))
import { SERVER_HANDLE_WAIT_MS } from './server-handle-wait'
import { toRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { toWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import type { WorkspaceLayoutChangeFrame } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  ENV,
  LEAF_ID,
  WT,
  serverLayout,
  serverTerminalTab
} from './testing/server-layout-frames.test-fixture'

function desktopPanes(layout: PublishedWorkspaceLayout | undefined) {
  return layout?.tabs.find((tab) => tab.id === toWebTerminalSurfaceTabId('host-tab-1'))?.terminal
    ?.panes
}

describe('server layout frames: a bound server pane whose handle has not arrived', () => {
  // Shown unbound, the pane would create its own terminal and drop the keys typed into it (C5-L312).
  it('waits as starting, then binds the handle session.tabs gives it', () => {
    let handle: string | null = null
    const translator = createServerLayoutFrameTranslator(ENV, () => () => handle)
    const server = serverLayout([serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty')])
    const snapshot: WorkspaceLayoutChangeFrame = {
      type: 'snapshot',
      epoch: 'e1',
      seq: 1,
      workspaces: [{ key: WT, layout: server }]
    }
    const drawn = translator.translate(snapshot)
    expect(drawn.type === 'snapshot' && desktopPanes(drawn.workspaces[0]?.layout)).toEqual([
      { leafId: LEAF_ID, status: 'starting' }
    ])

    handle = 'term_1'
    expect(translator.rebind(WT)).not.toBeNull()
    const next = translator.translate({ type: 'workspace', key: WT, layout: server })
    expect(next.type === 'workspace' && desktopPanes(next.layout)).toEqual([
      { leafId: LEAF_ID, ptyId: toRemoteRuntimePtyId('term_1', ENV) }
    ])
  })

  it('keeps the server status of a pane whose saved terminal died', () => {
    const translator = createServerLayoutFrameTranslator(ENV, () => () => null)
    const tab = serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty')
    const sleeping = {
      ...tab,
      terminal: {
        ...tab.terminal!,
        panes: [{ leafId: LEAF_ID, ptyId: 'server-pty', status: 'sleeping' as const }]
      }
    }
    const drawn = translator.translate({
      type: 'workspace',
      key: WT,
      layout: serverLayout([sleeping])
    })
    expect(drawn.type === 'workspace' && desktopPanes(drawn.layout)).toEqual([
      { leafId: LEAF_ID, status: 'sleeping' }
    ])
  })

  it('stops waiting once a slept or exited terminal never gets a handle', () => {
    let clock = 1_000
    const translator = createServerLayoutFrameTranslator(
      ENV,
      () => () => null,
      () => clock
    )
    const server = serverLayout([serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty')])
    const drawn = translator.translate({ type: 'workspace', key: WT, layout: server })
    expect(drawn.type === 'workspace' && desktopPanes(drawn.layout)).toEqual([
      { leafId: LEAF_ID, status: 'starting' }
    ])
    expect(translator.handleWaitDeadline()).toBe(1_000 + SERVER_HANDLE_WAIT_MS)

    clock += SERVER_HANDLE_WAIT_MS
    expect(translator.rebind(WT)).not.toBeNull()
    const after = translator.translate({ type: 'workspace', key: WT, layout: server })
    expect(after.type === 'workspace' && desktopPanes(after.layout)).toEqual([{ leafId: LEAF_ID }])
    expect(translator.handleWaitDeadline()).toBeNull()
  })

  it('still reports the deadline of a wait that ran out before anything redrew it', () => {
    let clock = 1_000
    const translator = createServerLayoutFrameTranslator(
      ENV,
      () => () => null,
      () => clock
    )
    const server = serverLayout([serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty')])
    translator.translate({ type: 'workspace', key: WT, layout: server })
    // The timer is rescheduled (a handle change elsewhere) only after the deadline passed.
    clock += SERVER_HANDLE_WAIT_MS + 50
    expect(translator.handleWaitDeadline()).toBe(1_000 + SERVER_HANDLE_WAIT_MS)
  })
})

describe('server layout apply routing: clearEditorFileUntitled', () => {
  let stopRoute: (() => void) | null = null
  afterEach(() => {
    stopRoute?.()
    stopRoute = null
  })

  it('routes Keep name to the paired server under the server’s unowned file id and clears server flags', () => {
    stopRoute = provideServerLayoutApplyRoutes(ENV, (worktreeId) =>
      worktreeId === WT
        ? {
            environmentId: ENV,
            serverTabId: (id) => id,
            desktopTabId: (id) => id,
            redraw: () => {}
          }
        : null
    )
    const filePath = '/work/untitled.md'
    const desktopFileId = ownedEditorFileId(filePath, WT, ENV)
    const expectedServerFileId = ownedEditorFileId(filePath, WT, undefined)

    const routedOpen = serverLayoutApplyFor(ENV, WT, {
      type: 'openEditorTab',
      tabId: 'tab-note',
      fileId: desktopFileId,
      contentType: 'editor',
      file: {
        filePath,
        relativePath: 'untitled.md',
        language: 'markdown',
        runtimeEnvironmentId: ENV,
        isUntitled: true,
        deleteUntouchedOnClose: false
      }
    })
    expect(routedOpen).not.toBeNull()

    const emptyServerModel: WorkspaceLayoutModel = {
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaces: {},
      records: {},
      legacy: { terminalRowOwners: {} }
    }
    const ctx = {
      mintId: () => 'mint-1',
      mintLeafId: () => '00000000-0000-4000-8000-000000000001',
      now: () => 1
    }
    const opened = applyLayoutCommand(
      emptyServerModel,
      { ...routedOpen!.command, workspace: WT },
      ctx
    )
    expect(opened.ok).toBe(true)
    if (!opened.ok) {
      return
    }
    expect(opened.model.workspaces[WT]?.editorFiles?.[0]).toMatchObject({
      filePath,
      isUntitled: true,
      deleteUntouchedOnClose: false
    })

    const routedClear = serverLayoutApplyFor(ENV, WT, {
      type: 'clearEditorFileUntitled',
      fileId: desktopFileId
    })
    expect(routedClear?.route.environmentId).toBe(ENV)
    expect(routedClear?.command).toEqual({
      type: 'clearEditorFileUntitled',
      fileId: expectedServerFileId
    })

    const cleared = applyLayoutCommand(
      opened.model,
      { ...routedClear!.command, workspace: WT },
      ctx
    )
    expect(cleared.ok).toBe(true)
    if (!cleared.ok) {
      return
    }
    expect(cleared.model.workspaces[WT]?.editorFiles?.[0]?.isUntitled).toBeUndefined()
    expect(cleared.model.workspaces[WT]?.editorFiles?.[0]?.deleteUntouchedOnClose).toBeUndefined()
  })
  it('expires an unbound dead-PTY server pane to startable after SERVER_HANDLE_WAIT_MS on an old desktop', () => {
    let clock = 1_000
    const translator = createServerLayoutFrameTranslator(
      ENV,
      () => () => null,
      () => clock
    )
    const rebootLayout = serverLayout([serverTerminalTab('host-tab-1', LEAF_ID, 'pty-ghost')])
    const snap = translator.translate({
      type: 'snapshot',
      workspaces: [{ key: WT, layout: rebootLayout }],
      seq: 1,
      epoch: 'epoch-reboot'
    })
    expect(snap.type).toBe('snapshot')
    if (snap.type === 'snapshot') {
      expect(desktopPanes(snap.workspaces[0]?.layout)).toEqual([
        { leafId: LEAF_ID, status: 'starting' }
      ])
    }

    clock += SERVER_HANDLE_WAIT_MS
    const expired = translator.rebind(WT)
    expect(expired?.workspaces).toEqual([
      {
        key: WT,
        change: 'records',
        bindings: { removed: [LEAF_ID] }
      }
    ])
  })

  it('consumes PublishedPane.terminalHandle directly and uses a bounded wait when ptyId has no handle yet on layout.remoteClient.v1 frames (S3)', () => {
    let clock = 5_000
    const handleLookup = vi.fn(() => 'should-not-be-called')
    const translator = createServerLayoutFrameTranslator(
      ENV,
      () => handleLookup,
      () => clock,
      { usesFrameHandles: true }
    )
    const withHandle = serverLayout([
      {
        ...serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty-1'),
        terminal: {
          root: { type: 'leaf', leafId: LEAF_ID },
          panes: [{ leafId: LEAF_ID, ptyId: 'server-pty-1', terminalHandle: 'live-handle-1' }]
        }
      }
    ])
    const snap = translator.translate({
      type: 'snapshot',
      workspaces: [{ key: WT, layout: withHandle }],
      seq: 1,
      epoch: 'ep-remote'
    })
    expect(snap.type).toBe('snapshot')
    if (snap.type === 'snapshot') {
      expect(desktopPanes(snap.workspaces[0]?.layout)).toEqual([
        { leafId: LEAF_ID, ptyId: toRemoteRuntimePtyId('live-handle-1', ENV) }
      ])
    }
    expect(handleLookup).not.toHaveBeenCalled()
    expect(translator.handleWaitDeadline()).toBeNull()

    // S3: pane with ptyId but no terminalHandle yet draws starting (preventing duplicate terminal spawn)
    // and expires to unbound/startable after SERVER_HANDLE_WAIT_MS if no handle ever arrives (dead persisted ptyId).
    const noHandleYet = serverLayout([serverTerminalTab('host-tab-1', LEAF_ID, 'pty-pending')])
    const snapPending = translator.translate({
      type: 'snapshot',
      workspaces: [{ key: WT, layout: noHandleYet }],
      seq: 2,
      epoch: 'ep-remote-2'
    })
    expect(snapPending.type).toBe('snapshot')
    if (snapPending.type === 'snapshot') {
      expect(desktopPanes(snapPending.workspaces[0]?.layout)).toEqual([
        { leafId: LEAF_ID, status: 'starting' }
      ])
    }
    expect(handleLookup).not.toHaveBeenCalled()
    expect(translator.handleWaitDeadline()).toBe(5_000 + SERVER_HANDLE_WAIT_MS)

    clock += SERVER_HANDLE_WAIT_MS
    const expired = translator.rebind(WT)
    expect(expired?.workspaces).toEqual([
      { key: WT, change: 'records', bindings: { removed: [LEAF_ID] } }
    ])
    expect(translator.handleWaitDeadline()).toBeNull()

    // Explicit sleeping status on a bound pane with no handle draws sleeping immediately and arms no 5s timer.
    const sleepingLayout = serverLayout([
      {
        ...serverTerminalTab('host-tab-1', LEAF_ID, 'pty-slept'),
        terminal: {
          root: { type: 'leaf', leafId: LEAF_ID },
          panes: [{ leafId: LEAF_ID, ptyId: 'pty-slept', status: 'sleeping' }]
        }
      }
    ])
    const snapSlept = translator.translate({
      type: 'snapshot',
      workspaces: [{ key: WT, layout: sleepingLayout }],
      seq: 3,
      epoch: 'ep-remote-3'
    })
    expect(snapSlept.type).toBe('snapshot')
    if (snapSlept.type === 'snapshot') {
      expect(desktopPanes(snapSlept.workspaces[0]?.layout)).toEqual([
        { leafId: LEAF_ID, status: 'sleeping' }
      ])
    }
    expect(translator.handleWaitDeadline()).toBeNull()
  })
})
