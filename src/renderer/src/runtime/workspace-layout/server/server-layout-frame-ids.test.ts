import { afterEach, describe, expect, it } from 'vitest'
import { createServerLayoutFrameTranslator } from './server-layout-frame-ids'
import { provideServerLayoutApplyRoutes } from './server-layout-apply-routes'
import { serverLayoutApplyFor } from './server-layout-apply'
import { createServerLayoutApplyRoute } from './server-layout-stream-policy'
import { ownedEditorFileId } from '../../../../../shared/workspace-session/workspace-session-pane-ownership'
import { applyLayoutCommand } from '../../../../../shared/workspace-layout/workspace-layout-commands'
import type { WorkspaceLayoutModel } from '../../../../../shared/workspace-layout/workspace-layout-model'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'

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
  // Shown unbound, the pane would create its own terminal and drop the keys typed into it.
  it('waits as starting, then binds the terminalHandle the server frame delivers', () => {
    const translator = createServerLayoutFrameTranslator(ENV)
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

    const bound = serverLayout([
      {
        ...serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty'),
        terminal: {
          root: { type: 'leaf', leafId: LEAF_ID },
          panes: [{ leafId: LEAF_ID, ptyId: 'server-pty', terminalHandle: 'term_1' }]
        }
      }
    ])
    const next = translator.translate({ type: 'workspace', key: WT, layout: bound })
    expect(next.type === 'workspace' && desktopPanes(next.layout)).toEqual([
      { leafId: LEAF_ID, ptyId: toRemoteRuntimePtyId('term_1', ENV) }
    ])
  })

  it('keeps the server status of a pane whose saved terminal died', () => {
    const translator = createServerLayoutFrameTranslator(ENV)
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
    const translator = createServerLayoutFrameTranslator(ENV, () => clock)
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
    const translator = createServerLayoutFrameTranslator(ENV, () => clock)
    const server = serverLayout([serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty')])
    translator.translate({ type: 'workspace', key: WT, layout: server })
    // The timer is rescheduled (a handle change elsewhere) only after the deadline passed.
    clock += SERVER_HANDLE_WAIT_MS + 50
    expect(translator.handleWaitDeadline()).toBe(1_000 + SERVER_HANDLE_WAIT_MS)
  })
})

describe('server layout apply routing', () => {
  let stopRoute: (() => void) | null = null
  afterEach(() => {
    stopRoute?.()
    stopRoute = null
  })

  it('cannot move a replacement terminal when a pane rebinds during the drag', () => {
    const translator = createServerLayoutFrameTranslator(ENV)
    const anchor = '22222222-2222-4222-8222-222222222222'
    const publish = (pty: string, handle: string) =>
      translator.translate({
        type: 'workspace',
        key: WT,
        layout: serverLayout([
          serverTerminalTab('source', LEAF_ID, pty, 1, handle),
          serverTerminalTab('target', anchor, 'shell', 2, 'term_2')
        ])
      })
    publish('running', 'term_1')
    const capabilities: string[] = []
    stopRoute = provideServerLayoutApplyRoutes(ENV, (worktreeId) =>
      createServerLayoutApplyRoute({
        environmentId: ENV,
        worktreeId,
        translator,
        capabilities,
        redraw: () => {}
      })
    )
    const drop = () =>
      serverLayoutApplyFor(ENV, WT, {
        type: 'movePaneToTab',
        tabId: toWebTerminalSurfaceTabId('source'),
        targetTabId: toWebTerminalSurfaceTabId('target'),
        leafId: LEAF_ID,
        targetLeafId: anchor,
        expectedPtyId: toRemoteRuntimePtyId('term_1', ENV),
        side: 'right'
      })
    expect(drop()).toBeNull()
    capabilities.push('layout.movePaneToTab.v1')
    expect(drop()?.command).toMatchObject({
      tabId: 'source',
      targetTabId: 'target',
      expectedPtyId: 'running'
    })
    publish('replacement', 'term_3')
    expect(drop()).toBeNull()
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
    const translator = createServerLayoutFrameTranslator(ENV, () => clock)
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

  it('consumes PublishedPane.terminalHandle directly and uses a bounded wait when ptyId has no handle yet on layout.remoteClient.v1 frames', () => {
    let clock = 5_000
    const translator = createServerLayoutFrameTranslator(ENV, () => clock)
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
    expect(translator.handleWaitDeadline()).toBeNull()

    // Pane with ptyId but no terminalHandle yet draws starting (preventing duplicate terminal spawn)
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

  it('drops unknown tab kinds from live frames while keeping known tabs, accurate id lookups, and subsequent record deltas', () => {
    const translator = createServerLayoutFrameTranslator(ENV)
    const knownTerminal = serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty-1')
    const unknownTab = {
      id: 'server-future-1',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: simulating a newer server's unknown tab kind.
      kind: 'future-kind' as PublishedWorkspaceLayout['tabs'][number]['kind'],
      entityId: 'future-1',
      executionHostId: 'local' as const,
      createdAt: 2,
      customTitle: 'Future Tab',
      color: null
    }
    const unknownOnlyTab = {
      id: 'server-future-2',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: simulating a newer server's unknown tab kind.
      kind: 'future-kind' as PublishedWorkspaceLayout['tabs'][number]['kind'],
      entityId: 'future-2',
      executionHostId: 'local' as const,
      createdAt: 3,
      customTitle: 'Future Split',
      color: null
    }
    const initial: PublishedWorkspaceLayout = {
      worktreeId: WT,
      groups: [
        { id: 'g-1', tabIds: [unknownTab.id, knownTerminal.id] },
        { id: 'g-future', tabIds: [unknownOnlyTab.id] }
      ],
      groupLayout: {
        type: 'split',
        direction: 'horizontal',
        first: { type: 'leaf', groupId: 'g-1' },
        second: { type: 'leaf', groupId: 'g-future' }
      },
      tabs: [unknownTab, knownTerminal, unknownOnlyTab],
      editorFiles: [],
      browserTabs: []
    }

    const snap = translator.translate({
      type: 'snapshot',
      epoch: 'ep-future',
      seq: 1,
      workspaces: [{ key: WT, layout: initial }]
    })
    expect(snap.type).toBe('snapshot')
    if (snap.type === 'snapshot') {
      const drawn = snap.workspaces[0]?.layout
      expect(drawn?.tabs.map((tab) => tab.id)).toEqual([toWebTerminalSurfaceTabId('host-tab-1')])
      expect(drawn?.groups).toEqual([
        { id: 'g-1', tabIds: [toWebTerminalSurfaceTabId('host-tab-1')] }
      ])
      expect(drawn?.groupLayout).toEqual({ type: 'leaf', groupId: 'g-1' })
    }

    // Tab ID lookups stay accurate even though the dropped unknown tab preceded the terminal tab.
    expect(translator.serverTabId(WT, toWebTerminalSurfaceTabId('host-tab-1'))).toBe('host-tab-1')
    expect(translator.desktopTabId(WT, 'host-tab-1')).toBe(toWebTerminalSurfaceTabId('host-tab-1'))
    // Raw serverLayout keeps the unknown tab intact so subsequent records deltas still apply.
    expect(translator.serverLayout(WT)?.tabs.map((tab) => tab.id)).toEqual([
      unknownTab.id,
      knownTerminal.id,
      unknownOnlyTab.id
    ])

    const delta = translator.translate({
      type: 'records',
      epoch: 'ep-future',
      seq: 2,
      workspaces: [
        {
          key: WT,
          change: 'records',
          tabs: { set: [{ ...unknownTab, customTitle: 'Updated Future Tab' }] }
        }
      ]
    })
    expect(delta).toEqual({ type: 'records', epoch: 'ep-future', seq: 2, workspaces: [] })
  })

  it('strips one-shot browser pages and unsaved texts only after the snapshot workspace has been flushed', () => {
    const translator = createServerLayoutFrameTranslator(ENV)
    const base = serverLayout([serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty-1')])
    const page = {
      id: 'p-1',
      workspaceId: 'br-1',
      worktreeId: WT,
      url: 'about:blank',
      title: 'report.html',
      loading: false,
      faviconUrl: null,
      canGoBack: false,
      canGoForward: false,
      loadError: null,
      createdAt: 1,
      browserRuntimeEnvironmentId: null
    }
    translator.translate({
      type: 'snapshot',
      epoch: 'ep-pages',
      seq: 1,
      workspaces: [
        {
          key: WT,
          layout: {
            ...base,
            browserPagesByWorkspace: { 'br-1': [page] },
            editorDrafts: { '/a.txt': { dirtyDraftContent: 'text' } }
          }
        }
      ]
    })
    const deltaWith = (seq: number, customTitle: string, withWorkspace = false) =>
      translator.translate({
        type: 'records',
        epoch: 'ep-pages',
        seq,
        workspaces: [
          {
            key: WT,
            change: 'records',
            ...(withWorkspace ? { workspace: { worktreeId: WT, groups: base.groups } } : {}),
            tabs: { set: [{ ...base.tabs[0]!, customTitle }] }
          }
        ]
      })
    deltaWith(2, 'Before Flush', true)
    expect(translator.serverLayout(WT)?.browserPagesByWorkspace?.['br-1']).toEqual([page])
    expect(translator.serverLayout(WT)?.editorDrafts).toBeDefined()
    translator.markHydrated([WT])
    const delta = deltaWith(3, 'After Flush')
    const ws = delta.type === 'records' ? delta.workspaces[0] : undefined
    expect(ws?.change === 'records' && ws.workspace?.browserPagesByWorkspace).toBeUndefined()
    expect(translator.serverLayout(WT)?.browserPagesByWorkspace).toBeUndefined()
    expect(translator.serverLayout(WT)?.editorDrafts).toBeUndefined()
  })
})

describe('server layout apply routing: a preview open names draft-holding previews', () => {
  let stopRoute: (() => void) | null = null
  afterEach(() => {
    stopRoute?.()
    stopRoute = null
  })

  it('sends them under the server tab ids, dropping tabs the server never held', () => {
    stopRoute = provideServerLayoutApplyRoutes(ENV, (worktreeId) =>
      worktreeId === WT
        ? {
            environmentId: ENV,
            serverTabId: (id) => (id === 'desktop-tab-a' ? 'server-tab-a' : null),
            desktopTabId: (id) => id,
            redraw: () => {}
          }
        : null
    )
    const routed = serverLayoutApplyFor(ENV, WT, {
      type: 'openEditorTab',
      tabId: 'tab-b',
      fileId: ownedEditorFileId('/work/b.ts', WT, ENV),
      contentType: 'editor',
      preview: true,
      dirtyTabIds: ['desktop-tab-a', 'unknown']
    })
    expect(routed?.command).toMatchObject({ dirtyTabIds: ['server-tab-a'] })
  })
})
