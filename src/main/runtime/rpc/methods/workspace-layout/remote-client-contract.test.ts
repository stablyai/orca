import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../../../shared/window-ownership/window-claims'
import { LAYOUT_REMOTE_CLIENT_CAPABILITY } from '../../../../../shared/workspace-layout/published-layout/layout-intents-capability'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { applyWorkspaceLayoutRecordChange } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import {
  readWorkspaceLayoutStreamFrame,
  type WorkspaceLayoutStreamFrame
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { darkSwitchRuntimeCapabilities } from '../../../construction/dark-switch-runtime-capabilities'
import { tagUpstreamReplyFrameSeq } from '../../../terminal/surface/workspace-layout-stream-hydration'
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

const WS = WORKTREE_ID
const WS_OTHER = 'repo-1::/workspace-other'

const ApplyReply = z.looseObject({
  ok: z.boolean(),
  code: z.string().optional(),
  frameSeq: z.number().int().optional(),
  result: z.looseObject({ woken: z.array(z.string()).optional() }).optional()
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

  it('populates attachable PublishedPane.terminalHandle on remote layout.subscribe and leaves dead/persisted PTYs startable (no fabricated starting)', async () => {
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

    // Simulate a server reboot where a persisted ptyId did not survive (no PTY record in ptysById).
    const ghostLeafId = '44444444-4444-4444-8444-444444444444'
    const ghostTabId = 'tab-reboot-ghost'
    const ghostPtyId = 'pty-ghost'
    const layoutApply = unaryMethod(eraseRpcMethods(LAYOUT_APPLY_METHODS), 'layout.apply')
    await layoutApply.handler(
      layoutApply.params!.parse({
        command: {
          type: 'createTerminalTab',
          workspace: WS,
          tabId: ghostTabId,
          leafId: ghostLeafId
        }
      }),
      makeContext(fixture.runtime, { connectionId: 'conn-remote-1' })
    )
    const session = fixture.session()
    fixture.runtime.requireStore().setWorkspaceSession!({
      ...session,
      terminalLayoutsByTabId: {
        ...session.terminalLayoutsByTabId,
        [ghostTabId]: {
          ...session.terminalLayoutsByTabId[ghostTabId]!,
          ptyIdsByLeafId: { [ghostLeafId]: ghostPtyId }
        }
      }
    })
    await flushMicrotasks()

    // Remote frame must NOT fabricate status: 'starting' for a missing PTY record (M1), so old and new
    // desktops both see the dead pane become startable instead of hanging on starting forever.
    const ghostLayout = foldStream(remoteFrames).get(WS)!
    const ghostPane = ghostLayout.tabs.find((tab) => tab.id === ghostTabId)!.terminal!.panes[0]!
    expect(ghostPane.ptyId).toBe(ghostPtyId)
    expect(ghostPane.terminalHandle).toBeUndefined()
    expect(ghostPane.status).toBeUndefined()

    // Now register the PTY -> remote stream immediately emits a gapless records frame with the attachable handle.
    fixture.runtime.registerPty(ghostPtyId, WS, null, { tabId: ghostTabId, leafId: ghostLeafId })
    await flushMicrotasks()

    const readyPane = foldStream(remoteFrames)
      .get(WS)!
      .tabs.find((tab) => tab.id === ghostTabId)!.terminal!.panes[0]!
    expect(readyPane.status).toBeUndefined()
    expect(readyPane.terminalHandle).toBe(fixture.handleOf(ghostPtyId))
    expect(fixture.runtime.resolveLiveLeafForHandle(readyPane.terminalHandle!)?.ptyId).toBe(
      ghostPtyId
    )

    remoteAbort.abort()
    localAbort.abort()
    await Promise.all([remoteRun, localRun])
  })

  it('scopes layout.reportView by (connectionId, viewId), prunes crashed views via liveViewIds, and cleans up on close/disconnect', async () => {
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

    // Crashed window view (no closed: true) is pruned when main sends a refresh with liveViewIds.
    await reportView.handler(
      reportView.params!.parse({
        activeGroupByWorkspace: { [WS]: 'group-crashed', [WS_OTHER]: 'group-crashed-other' },
        viewId: 'win-crashed'
      }),
      makeContext(fixture.runtime, { connectionId: 'conn-shared' })
    )
    expect(views.viewOf(WS, false)?.view.activeGroupId).toBe('group-crashed')
    await reportView.handler(
      reportView.params!.parse({
        activeGroupByWorkspace: { [WS]: 'group-main' },
        viewId: 'main',
        refresh: true,
        liveViewIds: ['main']
      }),
      makeContext(fixture.runtime, { connectionId: 'conn-shared' })
    )
    expect(views.viewOf(WS, false)?.view.activeGroupId).toBe('group-main')
    expect(views.viewOf(WS_OTHER, false)).toBeNull()

    // Disconnecting the shared socket cleans up remaining viewIds.
    fixture.runtime.cleanupSubscriptionsForConnection('conn-shared')
    expect(views.viewOf(WS, false)).toBeNull()
  })

  it('commits all 9 layout.remoteClient.v1 layout.apply commands with verified state effects and frameSeq', async () => {
    const fixture = await setupMainOwnedWorkspace({ split: true })
    const layoutApply = unaryMethod(eraseRpcMethods(LAYOUT_APPLY_METHODS), 'layout.apply')
    const callApply = async (command: Record<string, unknown>) =>
      ApplyReply.parse(
        await layoutApply.handler(
          layoutApply.params!.parse({ command }),
          makeContext(fixture.runtime, { connectionId: 'conn-remote', pairedDeviceId: 'dev-1' })
        )
      )

    const readWs = (key: string) =>
      fixture.runtime.workspaceLayoutReads.readPartition('local')?.layout.workspaces[key]
    const streamSub = fixture.runtime.subscribeWorkspaceLayouts(() => {})
    const groupId = streamSub.snapshot.find((entry) => entry.key === WS)!.layout.groups[0]!.id
    let lastSeq = streamSub.seq

    const assertCommitted = (reply: z.infer<typeof ApplyReply>, advanceExpected = true): void => {
      expect(reply.ok).toBe(true)
      expect(reply.frameSeq).toBeTypeOf('number')
      if (advanceExpected) {
        expect(reply.frameSeq!).toBeGreaterThan(lastSeq)
      } else {
        expect(reply.frameSeq!).toBeGreaterThanOrEqual(lastSeq)
      }
      lastSeq = reply.frameSeq!
    }

    // 1. renamePane
    assertCommitted(
      await callApply({
        type: 'renamePane',
        workspace: WS,
        tabId: TAB_ID,
        leafId: LEAF_A,
        title: 'server-logs'
      })
    )
    expect(fixture.session().terminalLayoutsByTabId[TAB_ID]?.titlesByLeafId?.[LEAF_A]).toBe(
      'server-logs'
    )

    // 2. moveTabs
    assertCommitted(
      await callApply({
        type: 'openEditorTab',
        workspace: WS,
        tabId: 'tab-ed-1',
        fileId: '/workspace/a.ts',
        contentType: 'editor',
        file: { filePath: '/workspace/a.ts', relativePath: 'a.ts', language: 'typescript' }
      })
    )
    assertCommitted(
      await callApply({
        type: 'moveTabs',
        workspace: WS,
        toGroupId: groupId,
        moves: [{ tabId: 'tab-ed-1', index: 0, afterTabId: null }]
      })
    )
    expect(readWs(WS)?.groups.find((g) => g.id === groupId)?.tabOrder[0]).toBe('tab-ed-1')

    // 3. renameEditorFiles
    assertCommitted(
      await callApply({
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
    )
    expect(readWs(WS)?.editorFiles?.map((f) => f.filePath)).toContain('/workspace/b.ts')
    expect(readWs(WS)?.editorFiles?.map((f) => f.filePath)).not.toContain('/workspace/a.ts')
    expect(readWs(WS)?.tabs.find((t) => t.id === 'tab-ed-1')?.entityId).toBe('/workspace/b.ts')

    // 4. moveTabToWorkspace
    assertCommitted(
      await callApply({
        type: 'moveTabToWorkspace',
        workspace: WS,
        toWorkspace: WS_OTHER,
        tabs: [
          { tabId: 'tab-ed-1', newTabId: 'tab-ed-moved', newEntityId: '/workspace-other/b.ts' }
        ],
        groupId: 'group-other',
        file: {
          filePath: '/workspace-other/b.ts',
          relativePath: 'b.ts',
          language: 'typescript'
        }
      })
    )
    expect(readWs(WS)?.tabs.some((t) => t.id === 'tab-ed-1')).toBe(false)
    expect(readWs(WS_OTHER)?.groups.find((g) => g.id === 'group-other')?.tabOrder).toEqual([
      'tab-ed-moved'
    ])

    // 5. replaceTabContent + 6. setBrowserTabProfile
    assertCommitted(
      await callApply({
        type: 'openBrowserTab',
        workspace: WS,
        tabId: 'tab-br-1',
        browserTabId: 'br-1',
        pageId: 'page-1',
        clientHost: { browserHostClientId: 'host-client-1', desktopOnly: true, savedAt: 1 }
      })
    )
    assertCommitted(
      await callApply({
        type: 'replaceTabContent',
        workspace: WS,
        replacement: {
          kind: 'browser-page',
          browserTabId: 'br-1',
          pageId: 'page-1',
          newPageId: 'page-2'
        }
      })
    )
    expect(readWs(WS)?.browserTabs?.find((b) => b.id === 'br-1')?.pageIds).toEqual(['page-2'])

    assertCommitted(
      await callApply({
        type: 'setBrowserTabProfile',
        workspace: WS,
        browserTabId: 'br-1',
        profileId: 'prof-1',
        sessionPartition: 'persist:prof-1'
      })
    )
    const browserTab = readWs(WS)?.browserTabs?.find((b) => b.id === 'br-1')
    expect(browserTab?.sessionProfileId).toBe('prof-1')
    expect(browserTab?.sessionPartition).toBe('persist:prof-1')

    // 7. restartPane: clears LEAF_B's binding in session layout.
    assertCommitted(
      await callApply({
        type: 'restartPane',
        workspace: WS,
        tabId: TAB_ID,
        paneKey: `${TAB_ID}:${LEAF_B}`
      })
    )
    expect(readWs(WS)?.leaves?.[LEAF_B]?.ptyId).toBeUndefined()

    // 8. startPane: accepts unbound LEAF_B cleanly and rejects unknown paneKey with pane_not_found.
    assertCommitted(
      await callApply({
        type: 'startPane',
        workspace: WS,
        tabId: TAB_ID,
        paneKey: `${TAB_ID}:${LEAF_B}`
      }),
      false
    )
    const missingPaneReply = await callApply({
      type: 'startPane',
      workspace: WS,
      tabId: TAB_ID,
      paneKey: `${TAB_ID}:99999999-9999-4999-8999-999999999999`
    })
    expect(missingPaneReply.ok).toBe(false)
    expect(missingPaneReply.code).toBe('pane_not_found')

    // 9. wake: seed a sleeping record via sleep, then wake (recordOnly) clears it and returns woken paneKey.
    const paneKeyA = `${TAB_ID}:${LEAF_A}`
    assertCommitted(
      await callApply({
        type: 'sleep',
        workspace: WS,
        tabId: TAB_ID,
        paneKeys: [paneKeyA],
        recordOnly: true,
        records: [
          {
            paneKey: paneKeyA,
            tabId: TAB_ID,
            worktreeId: WS,
            agent: 'claude',
            providerSession: { key: 'session_id', id: 'sess-1' },
            prompt: 'resume task',
            state: 'waiting',
            updatedAt: 1,
            capturedAt: 1
          }
        ]
      }),
      false
    )
    expect(readWs(WS)?.leaves?.[LEAF_A]?.sleeping).toBeDefined()

    const wakeReply = await callApply({
      type: 'wake',
      workspace: WS,
      tabId: TAB_ID,
      paneKeys: [paneKeyA],
      recordOnly: true
    })
    assertCommitted(wakeReply, false)
    expect(wakeReply.result?.woken).toEqual([paneKeyA])
    expect(readWs(WS)?.leaves?.[LEAF_A]?.sleeping).toBeUndefined()

    streamSub.unsubscribe()
  })

  it('allows desktop renderer layout.subscribe({ environmentId }) with windowKey + connectionId, and refuses remote callers without windowKey', async () => {
    const fixture = await setupMainOwnedWorkspace()
    const subscribe = streamingMethod('layout.subscribe')
    const frames: unknown[] = []
    const desktopAbort = new AbortController()
    // Desktop Electron renderers pass both windowKey and connectionId via ipcMain runtime:subscribe.
    await subscribe.handler(
      { workspaces: 'all', environmentId: 'env-unknown' },
      makeContext(fixture.runtime, {
        windowKey: 'main',
        connectionId: 'desktop-sender-1',
        signal: desktopAbort.signal
      }),
      (frame) => {
        frames.push(frame)
      }
    )
    // Unregistered environment ends cleanly rather than throwing forbidden.
    expect(frames).toEqual([{ type: 'end' }])

    // Remote RPC callers have connectionId without windowKey and must be refused.
    await expect(
      subscribe.handler(
        { workspaces: 'all', environmentId: 'env-unknown' },
        makeContext(fixture.runtime, { connectionId: 'remote-conn-1' }),
        () => {}
      )
    ).rejects.toThrow('forbidden')

    // S2: when remoteServerLayouts refuses a subscription, layout.subscribe rejects with the refusal code (not silent end).
    const refusedFrames: unknown[] = []
    const runtimeWithRefusal = Object.create(fixture.runtime, {
      remoteServerLayouts: {
        value: {
          subscribeForWindow: (opts: { onRefused?: (code: string) => void }) => {
            opts.onRefused?.('method_not_found')
            return { unsubscribe: () => {} }
          }
        }
      }
    })
    await expect(
      subscribe.handler(
        { workspaces: 'all', environmentId: 'env-refused' },
        makeContext(runtimeWithRefusal, {
          windowKey: 'main',
          connectionId: 'desktop-sender-1'
        }),
        (frame) => {
          refusedFrames.push(frame)
        }
      )
    ).rejects.toThrow('method_not_found')
    expect(refusedFrames).toEqual([])
  })

  it('preserves pure-client server frameSeq through replyAfterCommit (M1) and narrows applyPureClientRemoteCommand to S4 group commands (S1)', async () => {
    const fixture = await setupMainOwnedWorkspace()
    const applyMethod = unaryMethod(eraseRpcMethods(LAYOUT_APPLY_METHODS), 'layout.apply')
    const subscribe = streamingMethod('layout.subscribe')

    // Advance desktop main's local window seq to 5 (above server frameSeq 2) via local window subscription + writes.
    const ac = new AbortController()
    const frames: WorkspaceLayoutStreamFrame[] = []
    const subDone = subscribe.handler(
      { workspaces: 'all' },
      makeContext(fixture.runtime, { windowKey: 'main', signal: ac.signal }),
      (raw) => pushFrame(frames, raw)
    )
    await flushMicrotasks()
    const groupId = foldStream(frames).get(WS)?.groups[0]?.id ?? 'group-1'
    for (let i = 1; i <= 5; i += 1) {
      await applyMethod.handler(
        {
          command: {
            type: 'renamePane',
            workspace: WS,
            tabId: TAB_ID,
            leafId: LEAF_A,
            title: `Local ${i}`
          }
        },
        makeContext(fixture.runtime, { windowKey: 'main' })
      )
    }

    // M1: drive layout.apply through the real defineLayoutWriteMethod -> answerLayoutWrite -> replyAfterCommit
    // with upstream-tagged server frameSeq both BELOW (2) and ABOVE (9) desktop main's local window seq (5),
    // while untagged nested local replies (e.g. tab window calling applyRoutedLayoutCommand whose inner
    // answerLayoutWrite stamps the workspace owner's seq) MUST still resolve to the caller window's local seq.
    let nextServerSeq = 2
    let tagUpstream = true
    const applyClientSpy = vi
      .spyOn(fixture.runtime.splitWorkspaces, 'applyClient')
      .mockImplementation(async () => {
        const reply = {
          ok: true as const,
          result: { groupId: 'g-s4' },
          frameSeq: nextServerSeq
        }
        return tagUpstream ? tagUpstreamReplyFrameSeq(reply) : reply
      })
    try {
      const belowLocal = await applyMethod.handler(
        {
          command: {
            type: 'createEmptyGroup',
            workspace: WS,
            groupId: 'g-s4',
            split: { besideGroupId: groupId, direction: 'right' }
          }
        },
        makeContext(fixture.runtime, { windowKey: 'main' })
      )
      expect(belowLocal).toMatchObject({ ok: true, frameSeq: 2 })

      nextServerSeq = 9
      const aboveLocal = await applyMethod.handler(
        {
          command: {
            type: 'createEmptyGroup',
            workspace: WS,
            groupId: 'g-s4-2',
            split: { besideGroupId: groupId, direction: 'right' }
          }
        },
        makeContext(fixture.runtime, { windowKey: 'main' })
      )
      expect(aboveLocal).toMatchObject({ ok: true, frameSeq: 9 })

      // Untagged nested local reply (owner window seq 99 != caller window seq 5): must overwrite with caller's seq 5.
      tagUpstream = false
      nextServerSeq = 99
      const nestedLocal = await applyMethod.handler(
        {
          command: {
            type: 'createEmptyGroup',
            workspace: WS,
            groupId: 'g-local-nested',
            split: { besideGroupId: groupId, direction: 'right' }
          }
        },
        makeContext(fixture.runtime, { windowKey: 'main' })
      )
      expect(nestedLocal).toMatchObject({ ok: true, frameSeq: 5 })
    } finally {
      applyClientSpy.mockRestore()
    }
    ac.abort()
    await subDone

    // S1: real OrcaRuntimeWithWindowOwnership.applyLayoutCommand routes S4 group commands to remoteServerLayouts.applyDirect
    // and lets non-S4 desktop-main commands fall through to applyRoutedLayoutCommand instead of turning them into workspace_not_found.
    const directCalls: unknown[] = []
    const routedCalls: unknown[] = []
    const runtimeForS1 = Object.create(fixture.runtime, {
      splitWorkspaces: {
        value: {
          route: () => null,
          withOwnerPlacement: (_cmd: unknown, run: unknown) => run
        }
      },
      remoteServerLayouts: {
        value: {
          applyDirect: (_ws: unknown, cmd: unknown) => {
            directCalls.push(cmd)
            return Promise.resolve({
              ok: true as const,
              result: { groupId: 'g-direct' },
              frameSeq: 4
            })
          }
        }
      },
      applyRoutedLayoutCommand: {
        value: async (cmd: unknown) => {
          routedCalls.push(cmd)
          return { ok: true as const, result: {} }
        }
      }
    })
    const s4Reply = await runtimeForS1.applyLayoutCommand({
      type: 'splitGroup',
      workspace: WS,
      tabId: TAB_ID,
      besideGroupId: groupId,
      direction: 'right'
    })
    expect(s4Reply).toEqual({ ok: true, result: { groupId: 'g-direct' }, frameSeq: 4 })
    expect(directCalls).toHaveLength(1)
    expect(routedCalls).toHaveLength(0)

    const nonS4Reply = await runtimeForS1.applyLayoutCommand({
      type: 'renameTab',
      workspace: WS,
      tabId: TAB_ID,
      kind: 'generated',
      title: 'Agent Title'
    })
    expect(nonS4Reply).toEqual({ ok: true, result: {} })
    expect(directCalls).toHaveLength(1)
    expect(routedCalls).toHaveLength(1)
  })

  it('folds host-local popped-out tab groups in remote layout.subscribe until remote explicitly splits or closes (#70881)', async () => {
    vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
    try {
      const fixture = await setupMainOwnedWorkspace()
      const wsId = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WS)
      const liveWindows = new Set<string>([MAIN_WINDOW_KEY])
      fixture.runtime.windowOwnership.setPorts({
        windows: {
          isLive: (key) => liveWindows.has(key),
          isReady: (key) => liveWindows.has(key),
          openWindow: (req) => {
            liveWindows.add(req.windowKey)
            return true
          },
          waitUntilReady: async (key) => liveWindows.has(key),
          destroyWindow: (key) => void liveWindows.delete(key),
          closeWindow: (key) => void liveWindows.delete(key),
          focusWindow: () => true,
          requestRelease: async (_key, req) => ({ transferId: req.transferId, heldInput: {} }),
          notifyReleaseAborted: () => {},
          broadcastChanged: () => {},
          sendMoved: () => {},
          sendMoveFailed: () => {},
          getBounds: () => null,
          listRegisteredWindowKeys: () => [...liveWindows]
        },
        ptys: {
          movePtyToWindow: () => true,
          bindPtyToWindow: () => {},
          clearPtyHolder: () => {}
        }
      })

      const applyMethod = unaryMethod(eraseRpcMethods(LAYOUT_APPLY_METHODS), 'layout.apply')
      const opened = await applyMethod.handler(
        {
          command: { type: 'openBrowserTab', workspace: WS, url: 'https://example.com' }
        },
        makeContext(fixture.runtime, { windowKey: MAIN_WINDOW_KEY })
      )
      const browserTabId = z
        .object({ ok: z.literal(true), result: z.object({ tabId: z.string() }) })
        .parse(opened).result.tabId

      const subscribe = streamingMethod('layout.subscribe')
      const remoteFrames: WorkspaceLayoutStreamFrame[] = []
      const mainFrames: WorkspaceLayoutStreamFrame[] = []
      const remoteAbort = new AbortController()
      const mainAbort = new AbortController()
      const remoteRun = subscribe.handler(
        {},
        makeContext(fixture.runtime, {
          connectionId: 'conn-remote-popout',
          signal: remoteAbort.signal
        }),
        (frame) => pushFrame(remoteFrames, frame)
      )
      const mainRun = subscribe.handler(
        {},
        makeContext(fixture.runtime, { windowKey: MAIN_WINDOW_KEY, signal: mainAbort.signal }),
        (frame) => pushFrame(mainFrames, frame)
      )
      await flushMicrotasks()

      const opened2 = await applyMethod.handler(
        {
          command: { type: 'openBrowserTab', workspace: WS, url: 'https://example.org' }
        },
        makeContext(fixture.runtime, { windowKey: MAIN_WINDOW_KEY })
      )
      const browserTabId2 = z
        .object({ ok: z.literal(true), result: z.object({ tabId: z.string() }) })
        .parse(opened2).result.tabId
      await flushMicrotasks()

      const originGroupId = foldStream(remoteFrames).get(WS)!.groups[0]!.id
      const claimResult = await fixture.runtime.windowOwnership.groups.claimTab(
        { kind: 'tab', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS, tabId: browserTabId },
        'new-window',
        { cause: 'user' }
      )
      expect(claimResult).toMatchObject({ ok: true })
      const tabWindowKey = claimResult.ok ? claimResult.windowKey : ''
      const tabWindowFrames: WorkspaceLayoutStreamFrame[] = []
      const tabAbort = new AbortController()
      const tabRun = subscribe.handler(
        {},
        makeContext(fixture.runtime, { windowKey: tabWindowKey, signal: tabAbort.signal }),
        (frame) => pushFrame(tabWindowFrames, frame)
      )
      await flushMicrotasks()

      // Remote paired desktop still sees one unsplit group containing all tabs in original order.
      const remoteAfterPopout = foldStream(remoteFrames).get(WS)!
      expect(remoteAfterPopout.groups).toEqual([
        { id: originGroupId, tabIds: [TAB_ID, browserTabId, browserTabId2] }
      ])
      expect(remoteAfterPopout.groupLayout).toEqual({ type: 'leaf', groupId: originGroupId })

      // Host windows remain split: main keeps TAB_ID + browserTabId2, tab window holds browserTabId.
      expect(
        foldStream(mainFrames)
          .get(WS)!
          .groups.map((g) => g.tabIds)
      ).toEqual([[TAB_ID, browserTabId2]])
      expect(
        foldStream(tabWindowFrames)
          .get(WS)!
          .groups.map((g) => g.tabIds)
      ).toEqual([[browserTabId]])

      // Remote reorder across folded tab updates returnTo so the new order sticks.
      const moveReply = await applyMethod.handler(
        {
          command: {
            type: 'moveTab',
            workspace: WS,
            tabId: browserTabId2,
            toGroupId: originGroupId,
            index: 1,
            afterTabId: TAB_ID
          }
        },
        makeContext(fixture.runtime, { connectionId: 'conn-remote-popout' })
      )
      expect(moveReply).toMatchObject({ ok: true })
      await flushMicrotasks()
      expect(foldStream(remoteFrames).get(WS)!.groups).toEqual([
        { id: originGroupId, tabIds: [TAB_ID, browserTabId2, browserTabId] }
      ])

      // Remote explicit splitGroup clears returnTo so the requested split appears on the remote stream.
      const splitReply = await applyMethod.handler(
        {
          command: {
            type: 'splitGroup',
            workspace: WS,
            tabId: browserTabId,
            besideGroupId: originGroupId,
            direction: 'right'
          }
        },
        makeContext(fixture.runtime, { connectionId: 'conn-remote-popout' })
      )
      expect(splitReply).toMatchObject({ ok: true })
      await flushMicrotasks()

      const remoteAfterSplit = foldStream(remoteFrames).get(WS)!
      expect(remoteAfterSplit.groups).toHaveLength(2)
      expect(remoteAfterSplit.groupLayout?.type).toBe('split')
      expect(fixture.runtime.windowOwnership.poppedOutFoldsFor(wsId)).toEqual([])
      expect(
        foldStream(tabWindowFrames)
          .get(WS)!
          .groups.map((g) => g.tabIds)
      ).toEqual([[browserTabId]])

      // Closing the popped-out tab from the remote client removes it from both views.
      const closeReply = await applyMethod.handler(
        { command: { type: 'closeTabs', workspace: WS, tabIds: [browserTabId] } },
        makeContext(fixture.runtime, { connectionId: 'conn-remote-popout' })
      )
      expect(closeReply).toMatchObject({ ok: true })
      await flushMicrotasks()

      expect(foldStream(remoteFrames).get(WS)!.groups).toEqual([
        { id: originGroupId, tabIds: [TAB_ID, browserTabId2] }
      ])
      expect(
        foldStream(mainFrames)
          .get(WS)!
          .groups.map((g) => g.tabIds)
      ).toEqual([[TAB_ID, browserTabId2]])

      remoteAbort.abort()
      mainAbort.abort()
      tabAbort.abort()
      await Promise.all([remoteRun, mainRun, tabRun])
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
