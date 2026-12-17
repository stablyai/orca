// Contract: a reply to a client's layout-changing request names a frame that already shows every committed write, or is a refusal.
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { LayoutApplyParams } from '../../../shared/rpc-contract/workspace-layout/workspace-layout-params'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { applyWorkspaceLayoutRecordChange } from '../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { WorkspaceLayoutStreamEvent } from '../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import {
  LEAF_A,
  LEAF_B,
  PTY_A,
  TAB_ID,
  WORKTREE_ID,
  setupMainOwnedWorkspace
} from '../terminal/layout/main-owned-workspace-runtime-fixture'
import type { LayoutCommand } from '../../../shared/workspace-layout/workspace-layout-command-types'
import { LOCAL_CLI_RPC_CALLER, type RpcCallerIdentity } from './callers/rpc-caller-identity'
import { RpcDispatcher } from './dispatcher'
import { noteRequestWrite } from '../../persistence/request-write-scope'
import {
  defineMethod,
  eraseRpcMethods,
  isStreamingMethod,
  type RpcContext,
  type RpcMethod
} from './core'
import { defineLayoutWriteMethod } from './layout-write-method'
import { LAYOUT_APPLY_METHODS } from './methods/workspace-layout/workspace-layout'
import { ALL_RPC_METHODS } from './methods/rpc-method-registry'

const WS = WORKTREE_ID
const OTHER_LEAF = '33333333-3333-4333-8333-333333333333'
type CommandType = LayoutCommand['type'] | 'renameTabs'

/** One wire command per `layout.apply` type, against the fixture's split terminal tab. */
// Typed loosely: the wire accepts shapes the runtime's types narrow; the first test parses each one.
const COMMANDS: { [T in CommandType]?: { type: T } & Record<string, unknown> } = {
  createTerminalTab: {
    type: 'createTerminalTab',
    workspace: WS,
    tabId: 'tab-new',
    leafId: OTHER_LEAF
  },
  splitPane: {
    type: 'splitPane',
    workspace: WS,
    tabId: TAB_ID,
    leafId: LEAF_A,
    direction: 'vertical',
    newLeafId: OTHER_LEAF
  },
  closePane: { type: 'closePane', workspace: WS, tabId: TAB_ID, leafId: LEAF_B },
  renamePane: {
    type: 'renamePane',
    workspace: WS,
    tabId: TAB_ID,
    leafId: LEAF_A,
    title: 'named'
  },
  equalizePanes: { type: 'equalizePanes', workspace: WS, tabId: TAB_ID },
  movePane: {
    type: 'movePane',
    workspace: WS,
    tabId: TAB_ID,
    leafId: LEAF_A,
    targetLeafId: LEAF_B,
    side: 'right'
  },
  setPaneRatios: {
    type: 'setPaneRatios',
    workspace: WS,
    tabId: TAB_ID,
    ratios: [{ path: '', ratio: 0.3 }]
  },
  setChatPane: { type: 'setChatPane', workspace: WS, tabId: TAB_ID, leafId: null },
  moveTab: {
    type: 'moveTab',
    workspace: WS,
    tabId: TAB_ID,
    toGroupId: 'group-missing',
    index: 0
  },
  moveTabs: {
    type: 'moveTabs',
    workspace: WS,
    toGroupId: 'group-missing',
    moves: [{ tabId: TAB_ID, index: 0 }]
  },
  splitGroup: {
    type: 'splitGroup',
    workspace: WS,
    tabId: TAB_ID,
    besideGroupId: 'group-missing',
    direction: 'right'
  },
  createEmptyGroup: {
    type: 'createEmptyGroup',
    workspace: WS,
    groupId: 'group-empty',
    split: { besideGroupId: 'group-missing', direction: 'right' }
  },
  closeEmptyGroup: { type: 'closeEmptyGroup', workspace: WS, groupId: 'group-missing' },
  setGroupRatios: { type: 'setGroupRatios', workspace: WS, ratios: [{ path: '', ratio: 0.5 }] },
  closeTabs: { type: 'closeTabs', workspace: WS, tabIds: [TAB_ID] },
  renameTab: {
    type: 'renameTab',
    workspace: WS,
    tabId: TAB_ID,
    kind: 'custom',
    title: 'renamed'
  },
  renameTabs: {
    type: 'renameTabs',
    kind: 'generated',
    renames: [{ workspace: WS, tabId: TAB_ID, title: 'generated' }]
  },
  setTabProps: { type: 'setTabProps', workspace: WS, tabId: TAB_ID, isPinned: true },
  setTabFolder: { type: 'setTabFolder', workspace: WS, tabIds: [TAB_ID], folder: { name: 'W' } },
  updateTabFolder: {
    type: 'updateTabFolder',
    workspace: WS,
    groupId: 'group-missing',
    folderId: 'folder-missing',
    name: 'W'
  },
  movePaneToNewTab: {
    type: 'movePaneToNewTab',
    workspace: WS,
    tabId: TAB_ID,
    leafId: LEAF_B,
    groupId: 'group-missing',
    windowDetach: { ptyId: null }
  },
  openBrowserTab: {
    type: 'openBrowserTab',
    workspace: WS,
    tabId: 'tab-browser',
    browserTabId: 'browser-1',
    pageId: 'page-1'
  },
  openBrowserPage: {
    type: 'openBrowserPage',
    workspace: WS,
    browserTabId: 'browser-missing',
    pageId: 'page-2'
  },
  closeBrowserPage: {
    type: 'closeBrowserPage',
    workspace: WS,
    browserTabId: 'browser-missing',
    pageId: 'page-2'
  },
  replaceTabContent: {
    type: 'replaceTabContent',
    workspace: WS,
    replacement: {
      kind: 'browser-page',
      browserTabId: 'browser-missing',
      pageId: 'page-3',
      newPageId: 'page-4'
    }
  },
  setBrowserTabProfile: {
    type: 'setBrowserTabProfile',
    workspace: WS,
    browserTabId: 'browser-missing',
    profileId: null,
    sessionPartition: null
  },
  openEditorTab: {
    type: 'openEditorTab',
    workspace: WS,
    tabId: 'tab-editor',
    fileId: '/workspace/a.ts',
    contentType: 'editor',
    file: { filePath: '/workspace/a.ts', relativePath: 'a.ts', language: 'typescript' }
  },
  openAgentSessionTab: {
    type: 'openAgentSessionTab',
    workspace: WS,
    tabId: 'tab-chat',
    sessionId: 'session-1',
    agent: 'claude'
  },
  promotePreviewTab: { type: 'promotePreviewTab', workspace: WS, tabId: 'tab-missing' },
  clearEditorFileUntitled: {
    type: 'clearEditorFileUntitled',
    workspace: WS,
    fileId: '/workspace/missing.md'
  },
  openSimulatorTab: { type: 'openSimulatorTab', workspace: WS, tabId: 'tab-simulator' },
  openRoomTab: { type: 'openRoomTab', workspace: WS, tabId: 'tab-room', botGroupId: 'room-1' },
  moveTabToWorkspace: {
    type: 'moveTabToWorkspace',
    workspace: WS,
    toWorkspace: WS,
    tabs: [{ tabId: 'tab-missing', newTabId: 'tab-moved', newEntityId: 'entity' }],
    groupId: 'group-missing'
  },
  renameEditorFiles: {
    type: 'renameEditorFiles',
    workspace: WS,
    renames: [{ fileId: '/workspace/a.ts', newFileId: '/workspace/b.ts' }]
  },
  sleep: {
    type: 'sleep',
    workspace: WS,
    tabId: TAB_ID,
    paneKeys: [`${TAB_ID}:${LEAF_A}`],
    records: [],
    recordOnly: true
  },
  wake: {
    type: 'wake',
    workspace: WS,
    tabId: TAB_ID,
    paneKeys: [`${TAB_ID}:${LEAF_A}`],
    recordOnly: true
  },
  startPane: { type: 'startPane', workspace: WS, tabId: TAB_ID, paneKey: `${TAB_ID}:${LEAF_A}` },
  restartPane: {
    type: 'restartPane',
    workspace: WS,
    tabId: TAB_ID,
    paneKey: `${TAB_ID}:${LEAF_A}`
  },
  setDefaultTabsApplied: { type: 'setDefaultTabsApplied', workspace: WS },
  applyDefaultTabs: { type: 'applyDefaultTabs', workspace: WS, tabs: [] }
}

/** The command types `layout.apply` accepts, read from its schema so a new one must be added above. */
function wireCommandTypes(): string[] {
  return LayoutApplyParams.shape.command.options
    .flatMap((option) => [...(option._zod.propValues?.type ?? [])])
    .map(String)
    .sort()
}

type Layouts = Map<string, PublishedWorkspaceLayout>

/** What a client holds after reading main's frames: the snapshot, then each frame up to a position. */
function watchFrames(runtime: Awaited<ReturnType<typeof setupMainOwnedWorkspace>>['runtime']) {
  const frames: WorkspaceLayoutStreamEvent[] = []
  const subscription = runtime.subscribeWorkspaceLayouts((event) => frames.push(event))
  const base: Layouts = new Map(subscription.snapshot.map(({ key, layout }) => [key, layout]))
  return {
    frameCount: () => frames.length,
    shownAt(seq: number): Layouts {
      const held = new Map(base)
      for (const frame of frames) {
        if ((frame.seq ?? 0) > seq) {
          break
        }
        if (frame.type === 'records') {
          for (const change of frame.workspaces) {
            const next = applyWorkspaceLayoutRecordChange(held.get(change.key), change)
            if (next) {
              held.set(change.key, next)
            } else {
              held.delete(change.key)
            }
          }
        } else if (frame.type === 'removed') {
          held.delete(frame.key)
        } else {
          held.set(frame.key, frame.layout)
        }
      }
      return held
    },
    /** Main's committed layouts now, as a fresh subscriber's snapshot shows them. */
    committed(): Layouts {
      const fresh = runtime.subscribeWorkspaceLayouts(() => {})
      fresh.unsubscribe()
      return new Map(fresh.snapshot.map(({ key, layout }) => [key, layout]))
    }
  }
}

function contextOf(runtime: RpcContext['runtime'], caller?: RpcCallerIdentity): RpcContext {
  const context = { runtime, ...(caller ? { caller } : {}) }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers read only the runtime and optional caller fields.
  return context as RpcContext
}

const Reply = z.looseObject({
  frameSeq: z.number().int().optional(),
  ok: z.boolean().optional(),
  code: z.string().optional()
})

async function callRaw(
  method: RpcMethod,
  params: unknown,
  runtime: RpcContext['runtime'],
  caller?: RpcCallerIdentity
): Promise<unknown> {
  const parsed = method.params ? method.params.parse(params) : undefined
  return method.handler(parsed, contextOf(runtime, caller))
}

async function call(
  method: RpcMethod,
  params: unknown,
  runtime: RpcContext['runtime'],
  caller?: RpcCallerIdentity
) {
  return Reply.parse(await callRaw(method, params, runtime, caller))
}

/** The frame a reply names; every layout-write reply must name one. */
function frameOf(reply: z.infer<typeof Reply>): number {
  expect(reply.frameSeq).toBeTypeOf('number')
  return reply.frameSeq ?? -1
}

/** The reply names a frame that shows everything main committed before it, or is a refusal code that changed nothing. */
async function expectAnsweredAfterCommit(
  run: (runtime: RpcContext['runtime']) => Promise<unknown>
): Promise<'committed' | 'refused'> {
  const fixture = await setupMainOwnedWorkspace({ split: true })
  const watch = watchFrames(fixture.runtime)
  const before = watch.committed()
  // layout.apply answers a refusal as a value; a throw is a failed call, never a refusal.
  const raw = await run(fixture.runtime)
  const reply = Reply.parse(raw)
  expect(watch.shownAt(frameOf(reply))).toEqual(watch.committed())
  if (reply.ok === false) {
    expect(typeof reply.code).toBe('string')
    expect(watch.committed()).toEqual(before)
    return 'refused'
  }
  return 'committed'
}

describe('layout.apply replies', () => {
  const layoutApply = eraseRpcMethods(LAYOUT_APPLY_METHODS).find((m) => m.name === 'layout.apply')!

  it('cover every command type the wire accepts, each a valid wire command', () => {
    expect(Object.keys(COMMANDS).sort()).toEqual(wireCommandTypes())
    const invalid = Object.entries(COMMANDS).filter(
      ([, command]) => !LayoutApplyParams.safeParse({ command }).success
    )
    expect(invalid.map(([type]) => type)).toEqual([])
  })

  it.each(Object.entries(COMMANDS))(
    '%s: names a frame showing the commit, or answers a refusal code',
    async (_type, command) => {
      await expectAnsweredAfterCommit((runtime) => callRaw(layoutApply, { command }, runtime))
    }
  )

  it('commit on the common edits (the cases above are not all refusals)', async () => {
    const outcomes = await Promise.all(
      (['splitPane', 'closePane', 'renameTab', 'setTabProps', 'createTerminalTab'] as const).map(
        (type) =>
          expectAnsweredAfterCommit((runtime) =>
            callRaw(layoutApply, { command: COMMANDS[type] }, runtime)
          )
      )
    )
    expect(outcomes).toEqual(['committed', 'committed', 'committed', 'committed', 'committed'])
  })
})

const LAYOUT_SURFACES = [
  'layout.',
  'session.tabs.',
  'terminal.',
  'browser.tab',
  'browser.openUrl',
  'browser.profileDelete',
  'agentSession.'
]

/** Methods on the layout surfaces that change no tab, group or pane; the dispatcher still answers any write they queue only after it commits. */
const NOT_LAYOUT_WRITES = new Set([
  // Reads and streams.
  'layout.subscribe',
  'layout.unsubscribe',
  'layout.getRemoteSnapshots',
  'layout.reportView',
  'session.tabs.list',
  'session.tabs.listAll',
  'session.tabs.subscribe',
  'session.tabs.subscribeAll',
  'session.tabs.unsubscribe',
  'session.tabs.unsubscribeAll',
  'session.tabs.terminalShellChoices',
  'browser.tabList',
  'browser.tabShow',
  'browser.tabCurrent',
  'browser.tabAnnotations',
  'browser.tabProfileShow',
  'terminal.list',
  'terminal.read',
  'terminal.show',
  'terminal.wait',
  'terminal.resolveActive',
  'terminal.resolveIdentity',
  'terminal.resolvePane',
  'terminal.inspectProcess',
  'terminal.isRunningAgent',
  'terminal.agentStatus',
  'terminal.agentId',
  'terminal.getDisplayMode',
  'terminal.getAutoRestoreFit',
  'terminal.readKittyFile',
  'terminal.inferCodexQuestionSkip',
  'terminal.subscribe',
  'terminal.unsubscribe',
  'terminal.multiplex',
  'terminal.subscribeClaudeAgentViews',
  'terminal.viewClaudeAgent',
  // Pane processes, input and viewport: the layout holds the pane either way; frames show starts.
  'layout.reopenHeldPanes',
  'layout.startWslHeldPanes',
  'terminal.recoverPane',
  'terminal.stop',
  'terminal.stopExact',
  'terminal.send',
  'terminal.ackOutput',
  'terminal.openInputSession',
  'terminal.clearBuffer',
  'terminal.resetInputModes',
  'terminal.resizeForClient',
  'terminal.updateViewport',
  'terminal.restoreFit',
  'terminal.setAutoRestoreFit',
  'terminal.setDisplayMode',
  'terminal.setViewerColors',
  // Chat conversation reads, messages, approvals and options: no tab placement.
  'agentSession.accountUsage',
  'agentSession.acknowledgeAttention',
  'agentSession.agents',
  'agentSession.approveAutoReviewDenial',
  'agentSession.backgroundCommand',
  'agentSession.cancel',
  'agentSession.cancelUsageLimitContinue',
  'agentSession.ensure',
  'agentSession.commands',
  'agentSession.continuationContext',
  'agentSession.continueInterrupted',
  'agentSession.conversationCommand',
  'agentSession.conversationOutline',
  'agentSession.createSupport',
  'agentSession.earlierOperations',
  'agentSession.find',
  // Ends a removed host's chat processes; their tabs stay as the layout holds them.
  'agentSession.endHostChats',
  'agentSession.currentRequests',
  'agentSession.handoffStatus',
  'agentSession.history',
  'agentSession.hold',
  'agentSession.item',
  'agentSession.liveTextShown',
  'agentSession.mcp',
  'agentSession.mcpAppCallTool',
  'agentSession.mcpAppDocument',
  'agentSession.mcpAppReadResource',
  'agentSession.mcpAppSetModelContext',
  'agentSession.modelCatalog',
  'agentSession.options',
  'agentSession.queuedMessageDelete',
  'agentSession.queuedMessageEditHold',
  'agentSession.queuedMessageMove',
  'agentSession.queuedMessageSend',
  'agentSession.queuedMessageUpdate',
  'agentSession.queuedMessagesResume',
  'agentSession.queuedMessagesSendAll',
  'agentSession.readVisual',
  'agentSession.readVisualImage',
  'agentSession.release',
  'agentSession.respondToApproval',
  'agentSession.respondToQuestion',
  'agentSession.restartLaunchSettled',
  'agentSession.restartResumable',
  'agentSession.restartResumableDismiss',
  'agentSession.restartResume',
  'agentSession.resumeUsageLimitContinue',
  'agentSession.rewind',
  'agentSession.rewindCheckpoint',
  'agentSession.send',
  'agentSession.sendRecorded',
  'agentSession.setOption',
  'agentSession.setTargetSelection',
  'agentSession.signInEnv',
  'agentSession.skipAsyncQuestions',
  'agentSession.threadGoal',
  'agentSession.toolCaller',
  'agentSession.unsubscribe'
])

describe('RPC methods on the layout surfaces', () => {
  const methods = [
    ...eraseRpcMethods(ALL_RPC_METHODS),
    ...eraseRpcMethods(LAYOUT_APPLY_METHODS)
  ].filter((m): m is RpcMethod => !isStreamingMethod(m))

  it('each either answers through defineLayoutWriteMethod or is listed as changing no layout', () => {
    const unclassified = methods
      .filter((m) => LAYOUT_SURFACES.some((prefix) => m.name.startsWith(prefix)))
      .filter((m) => (m.answersLayoutWrite === true) === NOT_LAYOUT_WRITES.has(m.name))
      .map((m) => m.name)
    expect(unclassified).toEqual([])
  })

  const byName = (name: string) => methods.find((m) => m.name === name)!

  it.each([
    ['terminal.close', (handle: string) => ({ terminal: handle })],
    ['terminal.closeTab', (handle: string) => ({ terminal: handle })],
    ['terminal.rename', (handle: string) => ({ terminal: handle, title: 'renamed' })],
    ['terminal.setPaneTitle', (handle: string) => ({ terminal: handle, title: 'pane' })],
    ['terminal.focus', (handle: string) => ({ terminal: handle })],
    ['layout.setTabGroup', (handle: string) => ({ terminal: handle, group: 'Workers' })]
  ] as const)('%s names a frame showing its commit', async (name, params) => {
    const fixture = await setupMainOwnedWorkspace({ split: true })
    const watch = watchFrames(fixture.runtime)
    const reply = await call(byName(name), params(fixture.handleOf(PTY_A)), fixture.runtime)
    expect(watch.shownAt(frameOf(reply))).toEqual(watch.committed())
  })

  it.each([
    ['terminal.close', (handle: string) => ({ terminal: handle })],
    ['terminal.closeTab', (handle: string) => ({ terminal: handle })],
    ['terminal.rename', (handle: string) => ({ terminal: handle, title: 'renamed' })]
  ] as const)('%s keeps its CLI JSON shape: committed, no frameSeq', async (name, params) => {
    const shapeFor = async (caller?: RpcCallerIdentity) => {
      const fixture = await setupMainOwnedWorkspace({ split: true })
      const watch = watchFrames(fixture.runtime)
      const before = watch.committed()
      const reply = await call(
        byName(name),
        params(fixture.handleOf(PTY_A)),
        fixture.runtime,
        caller
      )
      // The CLI's answer still waits for the commit.
      expect(watch.committed()).not.toEqual(before)
      return reply
    }
    const window = await shapeFor()
    for (const caller of [
      LOCAL_CLI_RPC_CALLER,
      { kind: 'paired-device' as const, deviceId: 'd', agent: true as const }
    ]) {
      const cli = await shapeFor(caller)
      expect(cli).not.toHaveProperty('frameSeq')
      expect(Object.keys(cli).sort()).toEqual(
        Object.keys(window)
          .filter((key) => key !== 'frameSeq')
          .sort()
      )
    }
  })

  it('session.tabs.setTabProps names a frame showing the pin', async () => {
    const fixture = await setupMainOwnedWorkspace({ split: true })
    const watch = watchFrames(fixture.runtime)
    const reply = await call(
      byName('session.tabs.setTabProps'),
      { worktree: `id:${WS}`, tabId: TAB_ID, isPinned: true },
      fixture.runtime
    )
    expect(JSON.stringify([...watch.shownAt(frameOf(reply))])).toContain('"isPinned":true')
  })

  it('a refused request comes back as an error, not a frame', async () => {
    const fixture = await setupMainOwnedWorkspace({ split: true })
    await expect(
      call(byName('terminal.rename'), { terminal: 'term_missing', title: 'x' }, fixture.runtime)
    ).rejects.toThrow()
  })
})

/** Queues, without awaiting, a tab rename behind an earlier write still on its way to disk; as a close that starts its write and answers. */
function queueRenameBehindDisk(fixture: Awaited<ReturnType<typeof setupMainOwnedWorkspace>>) {
  const store = fixture.runtime.requireStore()
  let diskDone!: () => void
  const disk = new Promise<void>((resolve) => (diskDone = resolve))
  Object.assign(store, { flushPendingOrThrowAsync: () => disk })
  void store.runDurableMutation!(() => ({ value: true, persist: true }))
  setTimeout(diskDone, 20)
  void store.runDurableMutation!(() => {
    const session = fixture.session()
    store.setWorkspaceSession!({
      ...session,
      tabsByWorktree: {
        [WS]: session.tabsByWorktree[WS]!.map((tab) => ({ ...tab, customTitle: 'queued' }))
      }
    })
    return { value: true, persist: false }
  })
  return { queued: true }
}

describe('RPC dispatch', () => {
  it('answers any method only after the writes its call queued commit', async () => {
    const fixture = await setupMainOwnedWorkspace({ split: true })
    // Declared with plain defineMethod: a writer nobody marked still cannot answer early.
    const dispatcher = new RpcDispatcher({
      runtime: fixture.runtime,
      methods: [
        defineMethod({
          name: 'test.unmarkedWrite',
          permission: 'workspace',
          share: 'not-shared',
          params: null,
          handler: async () => queueRenameBehindDisk(fixture)
        })
      ]
    })
    const response = await dispatcher.dispatch(
      { id: 'w', authToken: 'local', method: 'test.unmarkedWrite' },
      { caller: { kind: 'desktop' } }
    )
    expect(response.ok).toBe(true)
    expect(fixture.session().tabsByWorktree[WS]![0]!.customTitle).toBe('queued')
  })
})

describe('nested answers', () => {
  it('a queued step that applies a layout command does not wait for itself', async () => {
    const fixture = await setupMainOwnedWorkspace({ split: true })
    const watch = watchFrames(fixture.runtime)
    const method = eraseRpcMethods([
      defineLayoutWriteMethod({
        name: 'test.queuedStep',
        permission: 'workspace',
        share: 'not-shared',
        params: null,
        handler: async () => {
          // As the chat tab queue: a noted step whose own apply answers through the same scope.
          const step = Promise.resolve().then(() =>
            fixture.runtime.applyLayoutCommand({
              type: 'renameTab',
              workspace: WS,
              tabId: TAB_ID,
              kind: 'custom',
              title: 'stepped'
            })
          )
          noteRequestWrite(step)
          return { queued: true }
        }
      })
    ])[0]!
    const reply = await call(method, undefined, fixture.runtime)
    expect(JSON.stringify([...watch.shownAt(frameOf(reply))])).toContain('stepped')
  })
})

describe('defineLayoutWriteMethod', () => {
  it('answers after a write the handler only queued', async () => {
    const fixture = await setupMainOwnedWorkspace({ split: true })
    const watch = watchFrames(fixture.runtime)
    const method = eraseRpcMethods([
      defineLayoutWriteMethod({
        name: 'test.queuedWrite',
        permission: 'workspace',
        share: 'not-shared',
        params: null,
        handler: async () => queueRenameBehindDisk(fixture)
      })
    ])[0]!
    const reply = await call(method, undefined, fixture.runtime)
    expect(JSON.stringify([...watch.shownAt(frameOf(reply))])).toContain('queued')
  })

  it('passes a refusal through as the error it threw', async () => {
    const fixture = await setupMainOwnedWorkspace({ split: true })
    const method = eraseRpcMethods([
      defineLayoutWriteMethod({
        name: 'test.refused',
        permission: 'workspace',
        share: 'not-shared',
        params: null,
        handler: async (): Promise<object> => {
          throw new Error('tab_pinned')
        }
      })
    ])[0]!
    await expect(call(method, undefined, fixture.runtime)).rejects.toThrow('tab_pinned')
  })
})
