import { describe, expect, it, vi } from 'vitest'
import { createServerLayoutFrameTranslator } from './server-layout-frame-ids'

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
