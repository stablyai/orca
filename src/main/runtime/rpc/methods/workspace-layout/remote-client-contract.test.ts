import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { LAYOUT_REMOTE_CLIENT_CAPABILITY } from '../../../../../shared/workspace-layout/published-layout/layout-intents-capability'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { applyWorkspaceLayoutRecordChange } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import {
  readWorkspaceLayoutStreamFrame,
  type WorkspaceLayoutStreamFrame
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { darkSwitchRuntimeCapabilities } from '../../../construction/dark-switch-runtime-capabilities'
import {
  LEAF_A,
  LEAF_B,
  PTY_A,
  PTY_B,
  TAB_ID,
  WORKTREE_ID,
  setupMainOwnedWorkspace
} from '../../../terminal/layout/main-owned-workspace-runtime-fixture'
import {
  eraseRpcMethods,
  isStreamingMethod,
  type RpcContext,
  type RpcMethod,
  type RpcStreamingMethod
} from '../../core'
import {
  LAYOUT_APPLY_METHODS,
  LAYOUT_VIEW_REPORT_METHODS,
  WORKSPACE_LAYOUT_METHODS
} from './workspace-layout'

vi.mock('../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const WS = WORKTREE_ID
const WS_OTHER = 'repo-1::/workspace-other'

const ApplyReply = z.looseObject({
  ok: z.boolean(),
  code: z.string().optional(),
  frameSeq: z.number().int().optional()
})

function streamingMethod(name: string): RpcStreamingMethod {
  const found = eraseRpcMethods(WORKSPACE_LAYOUT_METHODS).find((m) => m.name === name)
  if (!found || !isStreamingMethod(found)) {
    throw new Error(`missing streaming method: ${name}`)
  }
  return found
}

function unaryMethod(methods: readonly RpcMethod[], name: string): RpcMethod {
  const found = methods.find((m) => m.name === name)
  if (!found) {
    throw new Error(`missing unary method: ${name}`)
  }
  return found
}

function makeContext(
  runtime: RpcContext['runtime'],
  extra: Partial<Pick<RpcContext, 'connectionId' | 'windowKey' | 'signal' | 'pairedDeviceId'>> = {}
): RpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests provide the runtime and connection/window context fields read by these handlers.
  return { runtime, ...extra } as RpcContext
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

function foldStream(frames: WorkspaceLayoutStreamFrame[]): Map<string, PublishedWorkspaceLayout> {
  const map = new Map<string, PublishedWorkspaceLayout>()
  for (const frame of frames) {
    if (frame.type === 'snapshot') {
      map.clear()
      for (const { key, layout } of frame.workspaces) {
        map.set(key, layout)
      }
    } else if (frame.type === 'records') {
      for (const change of frame.workspaces) {
        const next = applyWorkspaceLayoutRecordChange(map.get(change.key), change)
        if (next) {
          map.set(change.key, next)
        } else {
          map.delete(change.key)
        }
      }
    }
  }
  return map
}

function pushFrame(target: WorkspaceLayoutStreamFrame[], raw: unknown): void {
  const parsed = readWorkspaceLayoutStreamFrame(raw)
  if (parsed) {
    target.push(parsed)
  }
}

describe('layout.remoteClient.v1 server contract', () => {
  it('advertises layout.remoteClient.v1 when main owns layout', () => {
    expect(darkSwitchRuntimeCapabilities()).toContain(LAYOUT_REMOTE_CLIENT_CAPABILITY)
  })

  it('populates attachable PublishedPane.terminalHandle on remote layout.subscribe and emits follow-up records when a bound PTY registers', async () => {
    const fixture = await setupMainOwnedWorkspace({ split: true })
    const subscribe = streamingMethod('layout.subscribe')
    const remoteFrames: WorkspaceLayoutStreamFrame[] = []
    const localFrames: WorkspaceLayoutStreamFrame[] = []
    const remoteAbort = new AbortController()
    const localAbort = new AbortController()

    const remoteRun = subscribe.handler(
      {},
      makeContext(fixture.runtime, { connectionId: 'conn-remote-1', signal: remoteAbort.signal }),
      (frame) => pushFrame(remoteFrames, frame)
    )
    const localRun = subscribe.handler(
      {},
      makeContext(fixture.runtime, { windowKey: 'main', signal: localAbort.signal }),
      (frame) => pushFrame(localFrames, frame)
    )
    await flushMicrotasks()

    const remoteSnapshot = foldStream(remoteFrames).get(WS)!
    const remotePanes = remoteSnapshot.tabs[0]!.terminal!.panes
    expect(remotePanes[0]!.terminalHandle).toBe(fixture.handleOf(PTY_A))
    expect(remotePanes[1]!.terminalHandle).toBe(fixture.handleOf(PTY_B))
    expect(fixture.runtime.resolveLiveLeafForHandle(remotePanes[0]!.terminalHandle!)?.ptyId).toBe(
      PTY_A
    )
    expect(fixture.runtime.resolveLiveLeafForHandle(remotePanes[1]!.terminalHandle!)?.ptyId).toBe(
      PTY_B
    )

    // Local window subscriber receives no terminalHandle.
    const localSnapshot = foldStream(localFrames).get(WS)!
    expect(localSnapshot.tabs[0]!.terminal!.panes[0]!.terminalHandle).toBeUndefined()
    expect(localSnapshot.tabs[0]!.terminal!.panes[1]!.terminalHandle).toBeUndefined()

    // Bind-first a new pane whose PTY is not registered yet -> starting, no terminalHandle.
    const newLeafId = '44444444-4444-4444-8444-444444444444'
    const newTabId = 'tab-pending'
    const newPtyId = 'pty-pending'
    const layoutApply = unaryMethod(eraseRpcMethods(LAYOUT_APPLY_METHODS), 'layout.apply')
    await layoutApply.handler(
      layoutApply.params!.parse({
        command: {
          type: 'createTerminalTab',
          workspace: WS,
          tabId: newTabId,
          leafId: newLeafId
        }
      }),
      makeContext(fixture.runtime, { connectionId: 'conn-remote-1' })
    )
    const session = fixture.session()
    fixture.runtime.requireStore().setWorkspaceSession!({
      ...session,
      terminalLayoutsByTabId: {
        ...session.terminalLayoutsByTabId,
        [newTabId]: {
          ...session.terminalLayoutsByTabId[newTabId]!,
          ptyIdsByLeafId: { [newLeafId]: newPtyId }
        }
      }
    })
    await flushMicrotasks()

    const pendingPane = foldStream(remoteFrames)
      .get(WS)!
      .tabs.find((tab) => tab.id === newTabId)!.terminal!.panes[0]!
    expect(pendingPane.ptyId).toBe(newPtyId)
    expect(pendingPane.terminalHandle).toBeUndefined()
    expect(pendingPane.status).toBe('starting')

    // Now register the PTY -> remote stream immediately emits a gapless records frame with the attachable handle.
    fixture.runtime.registerPty(newPtyId, WS, null, { tabId: newTabId, leafId: newLeafId })
    await flushMicrotasks()

    const readyPane = foldStream(remoteFrames)
      .get(WS)!
      .tabs.find((tab) => tab.id === newTabId)!.terminal!.panes[0]!
    expect(readyPane.status).toBeUndefined()
    expect(readyPane.terminalHandle).toBe(fixture.handleOf(newPtyId))
    expect(fixture.runtime.resolveLiveLeafForHandle(readyPane.terminalHandle!)?.ptyId).toBe(
      newPtyId
    )

    remoteAbort.abort()
    localAbort.abort()
    await Promise.all([remoteRun, localRun])
  })

  it('scopes layout.reportView by (connectionId, viewId) and supports per-view and connection cleanup', async () => {
    const fixture = await setupMainOwnedWorkspace({ split: true })
    const reportView = unaryMethod(eraseRpcMethods(LAYOUT_VIEW_REPORT_METHODS), 'layout.reportView')
    type RuntimeWithViews = {
      windowPublishers: {
        views: {
          viewOf: (
            ws: string,
            windowAttached: boolean
          ) => { view: { activeGroupId: string | null } } | null
        }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: windowPublishers is a protected field on OrcaRuntimeService's base class used here to assert view-report storage.
    const runtimeWithViews = fixture.runtime as unknown as RuntimeWithViews
    const { views } = runtimeWithViews.windowPublishers

    await reportView.handler(
      reportView.params!.parse({
        activeGroupByWorkspace: { [WS]: 'group-main' },
        viewId: 'main'
      }),
      makeContext(fixture.runtime, { connectionId: 'conn-shared' })
    )
    await reportView.handler(
      reportView.params!.parse({
        activeGroupByWorkspace: { [WS]: 'group-popout', [WS_OTHER]: 'group-other' },
        viewId: 'win-2'
      }),
      makeContext(fixture.runtime, { connectionId: 'conn-shared' })
    )

    expect(views.viewOf(WS, false)?.view.activeGroupId).toBe('group-popout')
    expect(views.viewOf(WS_OTHER, false)?.view.activeGroupId).toBe('group-other')

    // Explicit close of win-2 restores main's reported group for WS and clears WS_OTHER.
    await reportView.handler(
      reportView.params!.parse({
        activeGroupByWorkspace: {},
        viewId: 'win-2',
        closed: true
      }),
      makeContext(fixture.runtime, { connectionId: 'conn-shared' })
    )
    expect(views.viewOf(WS, false)?.view.activeGroupId).toBe('group-main')
    expect(views.viewOf(WS_OTHER, false)).toBeNull()

    // Disconnecting the shared socket cleans up remaining viewIds.
    fixture.runtime.cleanupSubscriptionsForConnection('conn-shared')
    expect(views.viewOf(WS, false)).toBeNull()
  })

  it('commits the remote layout.apply commands required by layout.remoteClient.v1', async () => {
    const fixture = await setupMainOwnedWorkspace({ split: true })
    const layoutApply = unaryMethod(eraseRpcMethods(LAYOUT_APPLY_METHODS), 'layout.apply')
    const callApply = async (command: Record<string, unknown>) =>
      ApplyReply.parse(
        await layoutApply.handler(
          layoutApply.params!.parse({ command }),
          makeContext(fixture.runtime, { connectionId: 'conn-remote', pairedDeviceId: 'dev-1' })
        )
      )

    const groupId = fixture.runtime
      .subscribeWorkspaceLayouts(() => {})
      .snapshot.find((entry) => entry.key === WS)!.layout.groups[0]!.id

    // 1. renamePane
    const renamePaneReply = await callApply({
      type: 'renamePane',
      workspace: WS,
      tabId: TAB_ID,
      leafId: LEAF_A,
      title: 'server-logs'
    })
    expect(renamePaneReply.ok).toBe(true)
    expect(renamePaneReply.frameSeq).toBeTypeOf('number')
    expect(fixture.session().terminalLayoutsByTabId[TAB_ID]?.titlesByLeafId?.[LEAF_A]).toBe(
      'server-logs'
    )

    // 2. openEditorTab -> moveTabs -> renameEditorFiles -> moveTabToWorkspace
    const editorOpen = await callApply({
      type: 'openEditorTab',
      workspace: WS,
      tabId: 'tab-ed-1',
      fileId: '/workspace/a.ts',
      contentType: 'editor',
      file: { filePath: '/workspace/a.ts', relativePath: 'a.ts', language: 'typescript' }
    })
    expect(editorOpen.ok).toBe(true)

    const moveTabsReply = await callApply({
      type: 'moveTabs',
      workspace: WS,
      toGroupId: groupId,
      moves: [{ tabId: 'tab-ed-1', index: 0, afterTabId: null }]
    })
    expect(moveTabsReply.ok).toBe(true)

    const renameFilesReply = await callApply({
      type: 'renameEditorFiles',
      workspace: WS,
      renames: [
        {
          fileId: '/workspace/a.ts',
          newFileId: '/workspace/b.ts',
          record: {
            fromFilePath: '/workspace/a.ts',
            file: { filePath: '/workspace/b.ts', relativePath: 'b.ts', language: 'typescript' }
          }
        }
      ]
    })
    expect(renameFilesReply.ok).toBe(true)

    const moveWorkspaceReply = await callApply({
      type: 'moveTabToWorkspace',
      workspace: WS,
      toWorkspace: WS_OTHER,
      tabs: [{ tabId: 'tab-ed-1', newTabId: 'tab-ed-moved', newEntityId: '/workspace-other/b.ts' }],
      groupId: 'group-other',
      file: {
        filePath: '/workspace-other/b.ts',
        relativePath: 'b.ts',
        language: 'typescript'
      }
    })
    expect(moveWorkspaceReply.ok).toBe(true)

    // 3. openBrowserTab -> replaceTabContent -> setBrowserTabProfile
    const browserOpen = await callApply({
      type: 'openBrowserTab',
      workspace: WS,
      tabId: 'tab-br-1',
      browserTabId: 'br-1',
      pageId: 'page-1',
      clientHost: { browserHostClientId: 'host-client-1', desktopOnly: true, savedAt: 1 }
    })
    expect(browserOpen.ok).toBe(true)

    const replaceReply = await callApply({
      type: 'replaceTabContent',
      workspace: WS,
      replacement: {
        kind: 'browser-page',
        browserTabId: 'br-1',
        pageId: 'page-1',
        newPageId: 'page-2'
      }
    })
    expect(replaceReply.ok).toBe(true)

    const profileReply = await callApply({
      type: 'setBrowserTabProfile',
      workspace: WS,
      browserTabId: 'br-1',
      profileId: 'prof-1',
      sessionPartition: 'persist:prof-1'
    })
    expect(profileReply.ok).toBe(true)

    // 4. startPane, restartPane, wake
    const startReply = await callApply({
      type: 'startPane',
      workspace: WS,
      tabId: TAB_ID,
      paneKey: `${TAB_ID}:${LEAF_A}`
    })
    expect(startReply.ok).toBe(true)

    const restartReply = await callApply({
      type: 'restartPane',
      workspace: WS,
      tabId: TAB_ID,
      paneKey: `${TAB_ID}:${LEAF_B}`
    })
    expect(restartReply.ok).toBe(true)

    const wakeReply = await callApply({
      type: 'wake',
      workspace: WS,
      tabId: TAB_ID,
      paneKeys: [`${TAB_ID}:${LEAF_A}`]
    })
    expect(wakeReply.ok).toBe(true)
  })
})
