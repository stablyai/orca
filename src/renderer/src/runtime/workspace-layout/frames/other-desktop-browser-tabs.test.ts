import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { publishWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { applyLayoutCommand } from '../../../../../shared/workspace-layout/workspace-layout-commands'
import { splitRatioIntentAt } from '../../../../../shared/workspace-layout/tab-groups/split-ratio-intents'
import {
  build,
  testContext,
  WS
} from '../../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import type { TabGroupLayoutNode } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { NO_HELD_TABS } from '@/store/workspace-layout/frames/workspace-layout-frame-held-tabs'
import {
  buildBrowserPage,
  buildWorkspaceFromPage
} from '@/store/slices/browser/pages/browser-page-records'
import * as browserHost from '../../browser/client-hosting/browser-client-host-identity'
import { sendLayoutApply } from '../commands/layout-apply-send'
import { expectTabFacts } from '../intents/layout-owner-pending-tab-facts'
import { serverLayoutApplyFor } from '../server/server-layout-apply'
import { provideServerLayoutApplyRoutes } from '../server/server-layout-apply-routes'
import { createServerLayoutFrameTranslator } from '../server/server-layout-frame-ids'
import { provideLayoutFrameWorkspaces } from './layout-frame-workspaces'
import {
  fullLayoutFrameBuildPatch,
  workspaceLayoutFrameBuildPatch
} from './workspace-layout-frame-builds'
import { hostedTabsHiddenBy, withoutOtherDesktopsOwnTabs } from './other-desktop-browser-tabs'

/** A server's workspace holding its own page, desktop A's hosted page, and desktop A's own tab. */
function serverLayout() {
  const { model } = build(testContext(), [
    { type: 'openBrowserTab', workspace: WS, pageId: 'server-page' },
    {
      type: 'openBrowserTab',
      workspace: WS,
      pageId: 'a-hosted-page',
      clientHost: { browserHostClientId: 'host-a', savedAt: 1 }
    },
    {
      type: 'openBrowserTab',
      workspace: WS,
      pageId: 'a-own-page',
      clientHost: { browserHostClientId: 'host-a', desktopOnly: true, savedAt: 1 }
    }
  ])
  return publishWorkspaceLayout(model.workspaces[WS]!, LOCAL_EXECUTION_HOST_ID)
}

function drawnPages(hides: 'desktopOnly' | 'everyHosted', ownHostClientId: string) {
  return withoutOtherDesktopsOwnTabs(serverLayout(), ownHostClientId, hides).browserTabs.flatMap(
    (tab) => tab.pageIds ?? []
  )
}

describe('which desktop-hosted browser tabs a frame build draws', () => {
  it("draws desktop A's hosted tab on desktop B from a paired server's frames, not A's own tab", () => {
    const hides = hostedTabsHiddenBy({ kind: 'environment', environmentId: 'server' })
    expect(drawnPages(hides, 'host-b')).toEqual(['server-page', 'a-hosted-page'])
  })

  it("hides every tab another desktop hosts from main's own frames: its client row shows it", () => {
    expect(drawnPages(hostedTabsHiddenBy({ kind: 'local' }), 'host-server')).toEqual([
      'server-page'
    ])
  })
})

describe('a split group another desktop’s own tab alone fills', () => {
  it('goes from the frame, while a genuinely empty split group stays', () => {
    const first = { type: 'openBrowserTab', workspace: WS, pageId: 'server-page' } as const
    const g1 = build(testContext(), [first]).model.workspaces[WS]!.groups[0]!.id
    const { model } = build(testContext(), [
      first,
      {
        type: 'openBrowserTab',
        workspace: WS,
        pageId: 'a-own-page',
        groupId: 'a-group',
        split: { besideGroupId: g1, direction: 'right' },
        clientHost: { browserHostClientId: 'host-a', desktopOnly: true, savedAt: 1 }
      },
      {
        type: 'createEmptyGroup',
        workspace: WS,
        groupId: 'empty',
        split: { besideGroupId: g1, direction: 'down' }
      }
    ])
    const layout = publishWorkspaceLayout(model.workspaces[WS]!, LOCAL_EXECUTION_HOST_ID)
    const drawn = withoutOtherDesktopsOwnTabs(layout, 'host-b')
    expect(drawn.groups.map((group) => group.id)).toEqual(
      layout.groups.map((group) => group.id).filter((id) => id !== 'a-group')
    )
    expect(JSON.stringify(drawn.groupLayout)).not.toContain('a-group')
    expect(JSON.stringify(drawn.groupLayout)).toContain('empty')
  })
})

it('keeps a pending blank tab but does not recreate a closed desktop tab from server placement alone', () => {
  const host = vi.spyOn(browserHost, 'readBrowserClientHostId').mockReturnValue('host-a')
  const store = createTestStore()
  const page = buildBrowserPage('a-own-page', WS, 'about:blank', undefined, null, 'a-own-page')
  const release = expectTabFacts({
    worktreeId: WS,
    tabId: 'a-own-page',
    label: page.title,
    browser: {
      record: buildWorkspaceFromPage(page.workspaceId, WS, page, [page.id]),
      pages: [page]
    }
  })
  const layout = serverLayout()
  const draw = () =>
    workspaceLayoutFrameBuildPatch(store.getState(), { [WS]: layout }, [WS], {
      keepsTerminalLayout: () => false,
      newRowFields: () => null,
      held: NO_HELD_TABS,
      hidesHosted: 'desktopOnly'
    })
  try {
    const first = draw()
    expect(first.groupsByWorktree?.[WS]?.[0]?.tabOrder).toEqual([
      'server-page',
      'a-hosted-page',
      'a-own-page'
    ])
    store.setState(first)
    release()
    store.setState(draw())
    expect(store.getState().browserPagesByWorkspace['a-own-page']?.[0]?.url).toBe('about:blank')

    // The next server frame still lists the placement after the desktop dropped its page.
    store.setState(store.getInitialState(), true)
    const redrawn = draw()
    expect(redrawn.groupsByWorktree?.[WS]?.[0]?.tabOrder).toEqual(['server-page', 'a-hosted-page'])
    expect(redrawn.browserPagesByWorkspace?.['a-own-page']).toBeUndefined()

    // Full and workspace builds stay aligned even if an orphaned browserPagesByWorkspace entry lingers.
    store.setState({ browserPagesByWorkspace: { 'a-own-page': [page] } })
    const holds = {
      keepsTerminalLayout: () => false,
      newRowFields: () => null,
      held: NO_HELD_TABS,
      hidesHosted: 'desktopOnly' as const
    }
    const inc = workspaceLayoutFrameBuildPatch(store.getState(), { [WS]: layout }, [WS], holds)
    const full = fullLayoutFrameBuildPatch(store.getState(), { [WS]: layout }, [WS], holds)
    expect(inc.groupsByWorktree?.[WS]?.[0]?.tabOrder).toEqual(['server-page', 'a-hosted-page'])
    expect(full.groupsByWorktree?.[WS]?.[0]?.tabOrder).toEqual(['server-page', 'a-hosted-page'])
  } finally {
    release()
    host.mockRestore()
  }
})

describe('resizing splits when hidden tabs prune a group from the drawn tree', () => {
  const ENV = 'server-1'
  const cleanups: (() => void)[] = []

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.()
    }
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  function mountServerRoute(layout: ReturnType<typeof publishWorkspaceLayout>) {
    const translator = createServerLayoutFrameTranslator(ENV)
    const translated = translator.translate({ type: 'workspace', key: WS, layout })
    const stop = provideServerLayoutApplyRoutes(ENV, (worktreeId) =>
      worktreeId === WS
        ? {
            environmentId: ENV,
            serverTabId: (id) => translator.serverTabId(WS, id),
            desktopTabId: (id) => translator.desktopTabId(WS, id),
            redraw: () => {},
            serverLayout: () => translator.serverLayout(WS)
          }
        : null
    )
    cleanups.push(stop)
    return translated.type === 'workspace' ? translated.layout : layout
  }

  function buildPairedSplit(hiddenPlacement: 'outer-right' | 'leading-left', desktopOnly?: true) {
    const ctx = testContext()
    const first = { type: 'openBrowserTab' as const, workspace: WS, pageId: 'chat-like' }
    const g1 = build(testContext(), [first]).model.workspaces[WS]!.groups[0]!.id
    const { model } = build(ctx, [
      first,
      {
        type: 'openBrowserTab',
        workspace: WS,
        pageId: 'b-own-page',
        groupId: 'g-b',
        split: { besideGroupId: g1, direction: 'right' },
        clientHost: { browserHostClientId: 'host-b', desktopOnly: true, savedAt: 1 }
      },
      {
        type: 'openBrowserTab',
        workspace: WS,
        pageId: 'a-own-page',
        groupId: 'g-a',
        split:
          hiddenPlacement === 'outer-right'
            ? { besideGroupId: g1, besideLastGroupId: 'g-b', direction: 'right' }
            : { besideGroupId: g1, direction: 'left' },
        clientHost: {
          browserHostClientId: 'host-a',
          ...(desktopOnly ? { desktopOnly } : {}),
          savedAt: 1
        }
      }
    ])
    const tree = model.workspaces[WS]!.groupLayout!
    const sizedTree: TabGroupLayoutNode = tree.type === 'split' ? { ...tree, ratio: 0.7 } : tree
    const sizedModel = {
      ...model,
      workspaces: {
        ...model.workspaces,
        [WS]: { ...model.workspaces[WS]!, groupLayout: sizedTree }
      }
    }
    return {
      g1,
      model: sizedModel,
      published: publishWorkspaceLayout(sizedModel.workspaces[WS]!, LOCAL_EXECUTION_HOST_ID)
    }
  }

  it('translates desktop B divider drag over split(split(g1, g2), g3[host-a]) and keeps outer ratio', () => {
    vi.spyOn(browserHost, 'readBrowserClientHostId').mockReturnValue('host-b')
    const { g1, model, published } = buildPairedSplit('outer-right', true)
    const drawn = mountServerRoute(published)
    const intent = splitRatioIntentAt(drawn.groupLayout!, '', 0.3)!
    expect(intent).toEqual({
      path: '',
      ratio: 0.3,
      split: { direction: 'horizontal', first: g1, second: 'g-b' }
    })
    expect(
      applyLayoutCommand(
        model,
        { type: 'setGroupRatios', workspace: WS, ratios: [intent] },
        testContext()
      )
    ).toEqual({ ok: false, code: 'group_set_changed' })

    const routed = serverLayoutApplyFor(ENV, WS, { type: 'setGroupRatios', ratios: [intent] })
    expect(routed?.command).toEqual({
      type: 'setGroupRatios',
      ratios: [
        { path: 'first', ratio: 0.3, split: { direction: 'horizontal', first: g1, second: 'g-b' } }
      ]
    })

    const applied =
      routed?.command.type === 'setGroupRatios'
        ? applyLayoutCommand(model, { ...routed.command, workspace: WS }, testContext())
        : undefined
    expect(applied?.ok).toBe(true)
    const updated = applied?.ok ? applied.model.workspaces[WS]!.groupLayout : undefined
    expect(updated?.type === 'split' && updated.ratio).toBe(0.7)
    expect(updated?.type === 'split' && updated.first.type === 'split' && updated.first.ratio).toBe(
      0.3
    )
  })

  it('rewrites split identity when the hidden group is the leading child at the same path', () => {
    vi.spyOn(browserHost, 'readBrowserClientHostId').mockReturnValue('host-b')
    const { g1, model, published } = buildPairedSplit('leading-left', true)
    const drawn = mountServerRoute(published)
    const intent = splitRatioIntentAt(drawn.groupLayout!, '', 0.35)!
    expect(intent).toEqual({
      path: '',
      ratio: 0.35,
      split: { direction: 'horizontal', first: g1, second: 'g-b' }
    })

    const routed = serverLayoutApplyFor(ENV, WS, { type: 'setGroupRatios', ratios: [intent] })
    expect(routed?.command).toEqual({
      type: 'setGroupRatios',
      ratios: [
        { path: '', ratio: 0.35, split: { direction: 'horizontal', first: 'g-a', second: 'g-b' } }
      ]
    })

    const applied =
      routed?.command.type === 'setGroupRatios'
        ? applyLayoutCommand(model, { ...routed.command, workspace: WS }, testContext())
        : undefined
    expect(applied?.ok).toBe(true)
    expect(
      applied?.ok &&
        applied.model.workspaces[WS]!.groupLayout?.type === 'split' &&
        applied.model.workspaces[WS]!.groupLayout.ratio
    ).toBe(0.35)
  })

  it('prunes unbacked own desktop-only tabs and unknown tab kinds when translating paired-server ratios', () => {
    vi.spyOn(browserHost, 'readBrowserClientHostId').mockReturnValue('host-b')
    const { g1, published } = buildPairedSplit('outer-right', true)
    // g-b is an unbacked own desktopOnly tab on the outer right of split(g1, g-c), and g-a is host-a.
    const { browserTabStates: _s, browserPagesByWorkspace: _p, ...stripped } = published
    const serverWithC = {
      ...stripped,
      groups: [...stripped.groups, { id: 'g-c', tabIds: ['tab-c'] }],
      tabs: [...stripped.tabs, { ...stripped.tabs[0]!, id: 'tab-c', entityId: 'tab-c' }],
      groupLayout: {
        type: 'split' as const,
        direction: 'horizontal' as const,
        ratio: 0.6,
        first: {
          type: 'split' as const,
          direction: 'horizontal' as const,
          ratio: 0.5,
          first: { type: 'leaf' as const, groupId: g1 },
          second: { type: 'leaf' as const, groupId: 'g-c' }
        },
        second: {
          type: 'split' as const,
          direction: 'horizontal' as const,
          ratio: 0.5,
          first: { type: 'leaf' as const, groupId: 'g-a' },
          second: { type: 'leaf' as const, groupId: 'g-b' }
        }
      }
    }
    mountServerRoute(serverWithC)
    const intent = {
      path: '',
      ratio: 0.4,
      split: { direction: 'horizontal' as const, first: g1, second: 'g-c' }
    }
    // Without local backing for g-b, drawn tree collapses to split(g1, g-c), so '' translates to 'first'.
    const unbacked = serverLayoutApplyFor(
      ENV,
      WS,
      { type: 'setGroupRatios', ratios: [intent] },
      { browserTabsByWorktree: {} }
    )
    expect(unbacked?.command).toEqual({
      type: 'setGroupRatios',
      ratios: [
        { path: 'first', ratio: 0.4, split: { direction: 'horizontal', first: g1, second: 'g-c' } }
      ]
    })

    // With local backing for g-b (kept) while g-a stays hidden, drawn tree is split(split(g1, g-c), g-b),
    // so root '' rewrites split.second from 'g-b' to canonical leading 'g-a'.
    const bTab = stripped.browserTabs.find((t) => t.clientHost?.browserHostClientId === 'host-b')!
    const rootIntent = {
      path: '',
      ratio: 0.45,
      split: { direction: 'horizontal' as const, first: g1, second: 'g-b' }
    }
    const backed = serverLayoutApplyFor(
      ENV,
      WS,
      { type: 'setGroupRatios', ratios: [rootIntent] },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only tab id is read to check local backing.
      { browserTabsByWorktree: { [WS]: [{ id: bTab.id }] as never } }
    )
    expect(backed?.command).toEqual({
      type: 'setGroupRatios',
      ratios: [
        { path: '', ratio: 0.45, split: { direction: 'horizontal', first: g1, second: 'g-a' } }
      ]
    })

    // A pending own desktop-only tab waiting on its first frame stays visible too.
    const page = buildBrowserPage('p-b', WS, 'about:blank', undefined, null, 'p-b')
    const releasePending = expectTabFacts({
      worktreeId: WS,
      tabId: bTab.id,
      label: 'Example',
      browser: { record: buildWorkspaceFromPage(bTab.id, WS, page, [page.id]), pages: [page] }
    })
    cleanups.push(releasePending)
    const pendingRouted = serverLayoutApplyFor(
      ENV,
      WS,
      { type: 'setGroupRatios', ratios: [rootIntent] },
      { browserTabsByWorktree: {} }
    )
    expect(pendingRouted?.command).toEqual({
      type: 'setGroupRatios',
      ratios: [
        { path: '', ratio: 0.45, split: { direction: 'horizontal', first: g1, second: 'g-a' } }
      ]
    })
    releasePending()

    // Unknown server tab kind filling g-u alone is pruned by filterUnknownServerTabKinds; '' -> 'first'.
    const withUnknown = {
      ...stripped,
      groups: [
        { id: g1, tabIds: [stripped.tabs[0]!.id] },
        { id: 'g-c', tabIds: ['tab-c'] },
        { id: 'g-u', tabIds: ['tab-u'] }
      ],
      tabs: [
        stripped.tabs[0]!,
        { ...stripped.tabs[0]!, id: 'tab-c', entityId: 'tab-c' },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: simulates a newer server tab kind.
        { ...stripped.tabs[0]!, id: 'tab-u', entityId: 'tab-u', kind: 'future-kind' } as never
      ],
      browserTabs: [stripped.browserTabs[0]!],
      groupLayout: {
        type: 'split' as const,
        direction: 'horizontal' as const,
        ratio: 0.5,
        first: {
          type: 'split' as const,
          direction: 'horizontal' as const,
          ratio: 0.5,
          first: { type: 'leaf' as const, groupId: g1 },
          second: { type: 'leaf' as const, groupId: 'g-c' }
        },
        second: { type: 'leaf' as const, groupId: 'g-u' }
      }
    }
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    mountServerRoute(withUnknown)
    const unknownRouted = serverLayoutApplyFor(ENV, WS, {
      type: 'setGroupRatios',
      ratios: [intent]
    })
    expect(unknownRouted?.command).toEqual({
      type: 'setGroupRatios',
      ratios: [
        { path: 'first', ratio: 0.4, split: { direction: 'horizontal', first: g1, second: 'g-c' } }
      ]
    })
  })

  it('translates local-window ratios when another desktop hosted tab is hidden via everyHosted', () => {
    vi.spyOn(browserHost, 'readBrowserClientHostId').mockReturnValue('host-server')
    const ctx = testContext()
    const first = { type: 'openBrowserTab' as const, workspace: WS, pageId: 'local-1' }
    const g1 = build(testContext(), [first]).model.workspaces[WS]!.groups[0]!.id
    const { model } = build(ctx, [
      first,
      {
        type: 'openBrowserTab',
        workspace: WS,
        pageId: 'local-2',
        groupId: 'g-2',
        split: { besideGroupId: g1, direction: 'right' }
      },
      {
        type: 'openBrowserTab',
        workspace: WS,
        pageId: 'a-hosted',
        groupId: 'g-a',
        split: { besideGroupId: g1, besideLastGroupId: 'g-2', direction: 'right' },
        clientHost: { browserHostClientId: 'host-a', savedAt: 1 }
      }
    ])
    const published = publishWorkspaceLayout(model.workspaces[WS]!, LOCAL_EXECUTION_HOST_ID)
    cleanups.push(provideLayoutFrameWorkspaces((id) => (id === WS ? published : undefined)))

    let sentCommand: unknown
    vi.stubGlobal('window', {
      api: {
        runtime: {
          call: ({ params }: { params?: { command?: unknown } }) => {
            sentCommand = params?.command
            return Promise.resolve({ id: '1', ok: true, result: { ok: true, result: {} } })
          }
        }
      }
    })

    const drawn = withoutOtherDesktopsOwnTabs(published, 'host-server', 'everyHosted')
    const intent = splitRatioIntentAt(drawn.groupLayout!, '', 0.25)!
    sendLayoutApply(
      createTestStore().getState(),
      WS,
      { type: 'setGroupRatios', ratios: [intent] },
      {
        apply: () => {},
        asToday: () => {}
      }
    )
    expect(sentCommand).toEqual({
      type: 'setGroupRatios',
      workspace: WS,
      ratios: [
        { path: 'first', ratio: 0.25, split: { direction: 'horizontal', first: g1, second: 'g-2' } }
      ]
    })
  })

  it('leaves matching commands untouched when a hidden tab shares a group and keeps stale intents refused', () => {
    vi.spyOn(browserHost, 'readBrowserClientHostId').mockReturnValue('host-b')
    const { g1, model, published } = buildPairedSplit('outer-right', true)
    mountServerRoute(published)
    const stale = {
      path: '',
      ratio: 0.3,
      split: { direction: 'horizontal' as const, first: g1, second: 'g-stale' }
    }
    const routedStale = serverLayoutApplyFor(ENV, WS, { type: 'setGroupRatios', ratios: [stale] })
    expect(routedStale?.command).toEqual({ type: 'setGroupRatios', ratios: [stale] })
    const refused =
      routedStale?.command.type === 'setGroupRatios'
        ? applyLayoutCommand(model, { ...routedStale.command, workspace: WS }, testContext())
        : undefined
    expect(refused).toEqual({ ok: false, code: 'group_set_changed' })

    // A non-desktopOnly hosted tab stays visible on a paired server, so no group is pruned and the command stays untouched.
    const { g1: sg1, published: sharedPublished } = buildPairedSplit('outer-right', undefined)
    mountServerRoute(sharedPublished)
    const nonDesktopOnlyIntent = splitRatioIntentAt(sharedPublished.groupLayout!, 'first', 0.2)!
    const nonDesktopOnlyCmd = { type: 'setGroupRatios' as const, ratios: [nonDesktopOnlyIntent] }
    const routedShared = serverLayoutApplyFor(ENV, WS, nonDesktopOnlyCmd)
    expect(routedShared?.command).toBe(nonDesktopOnlyCmd)
    expect(routedShared?.command).toEqual({
      type: 'setGroupRatios',
      ratios: [
        { path: 'first', ratio: 0.2, split: { direction: 'horizontal', first: sg1, second: 'g-b' } }
      ]
    })

    // Composes with server-side pull-request/git-graph visibility in applyLayoutCommand.
    const prModel = build(
      testContext(),
      [
        {
          type: 'openEditorTab',
          workspace: WS,
          fileId: 'pr:1',
          contentType: 'pull-request',
          groupId: 'g-pr',
          split: { besideGroupId: g1, besideLastGroupId: 'g-a', direction: 'right' }
        }
      ],
      model
    ).model
    // Server projected out g-pr before streaming `published` to desktop B.
    const drawnForPr = mountServerRoute(published)
    const prIntent = splitRatioIntentAt(drawnForPr.groupLayout!, '', 0.3)!
    const routedPr = serverLayoutApplyFor(ENV, WS, { type: 'setGroupRatios', ratios: [prIntent] })
    const appliedPr =
      routedPr?.command.type === 'setGroupRatios'
        ? applyLayoutCommand(
            prModel,
            { ...routedPr.command, workspace: WS },
            { ...testContext(), visibility: { tab: (tab) => tab.kind !== 'pull-request' } }
          )
        : undefined
    expect(appliedPr?.ok).toBe(true)
    const prTree = appliedPr?.ok ? appliedPr.model.workspaces[WS]!.groupLayout : undefined
    expect(
      prTree?.type === 'split' &&
        prTree.first.type === 'split' &&
        prTree.first.first.type === 'split' &&
        prTree.first.first.ratio
    ).toBe(0.3)
  })
})
