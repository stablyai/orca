import { expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { LayoutApplyParams } from '../../../../../shared/rpc-contract/workspace-layout/workspace-layout-params'
import { SetGroupRatiosCommand } from '../../../../../shared/rpc-contract/workspace-layout/workspace-layout-ratio-params'
import type { WindowLayoutCommand } from './layout-apply-send'
import { layoutCommandForWire } from './layout-apply-call'
import { visibleGroupTree } from '../../../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import {
  build,
  testContext,
  WS
} from '../../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { publishWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { splitRatioIntentAt } from '../../../../../shared/workspace-layout/tab-groups/split-ratio-intents'
import type { WorkspaceLayoutModel } from '../../../../../shared/workspace-layout/workspace-layout-model'
import type { BrowserTabVisibility } from '../../../../../shared/browser/client-hosting/browser-tab-visibility'
import { applyLayoutCommand } from '../../../../../shared/workspace-layout/workspace-layout-commands'
import { withoutOtherDesktopsOwnTabs } from '../frames/other-desktop-browser-tabs'
import { holdDrawnTabs } from '../intents/layout-owner-drawn-tab-holds'
import { translateDrawnGroupRatios } from './layout-apply-group-ratios'

const VIEW: BrowserTabVisibility = { ownHostClientId: 'sender', hides: 'desktopOnly' }
const OTHER = { browserHostClientId: 'other', desktopOnly: true as const, savedAt: 1 }
const leaf = (groupId: string) => ({ type: 'leaf', groupId })
const split = (first: unknown, second: unknown, ratio: number) => ({
  type: 'split',
  direction: 'horizontal',
  first,
  second,
  ratio
})

function fixture(hidden: 'outer' | 'leading' | 'none' = 'leading', empty = false, pr = false) {
  const ctx = testContext()
  let { model } = build(ctx, [{ type: 'openBrowserTab', workspace: WS, groupId: 'B', pageId: 'b' }])
  model = build(
    ctx,
    [
      empty
        ? {
            type: 'createEmptyGroup',
            workspace: WS,
            groupId: 'A',
            split: { besideGroupId: 'B', direction: 'left' }
          }
        : {
            type: 'openBrowserTab',
            workspace: WS,
            groupId: 'A',
            pageId: 'a',
            split: { besideGroupId: 'B', direction: 'left' }
          }
    ],
    model
  ).model
  if (hidden !== 'none') {
    model = build(
      ctx,
      [
        {
          type: 'openBrowserTab',
          workspace: WS,
          groupId: 'H',
          pageId: 'h',
          clientHost: OTHER,
          split:
            hidden === 'outer'
              ? { besideGroupId: 'A', besideLastGroupId: 'B', direction: 'right' }
              : { besideGroupId: 'A', direction: 'left' }
        }
      ],
      model
    ).model
  }
  if (pr) {
    model = build(
      ctx,
      [
        {
          type: 'openEditorTab',
          workspace: WS,
          groupId: 'PR',
          fileId: 'pr',
          contentType: 'pull-request',
          split: { besideGroupId: 'H', direction: 'left' }
        }
      ],
      model
    ).model
  }
  model = build(
    ctx,
    [{ type: 'setGroupRatios', workspace: WS, ratios: [{ path: '', ratio: 0.7 }] }],
    model
  ).model
  return { ctx, model }
}

function frameOf(model: WorkspaceLayoutModel) {
  const published = publishWorkspaceLayout(model.workspaces[WS]!, LOCAL_EXECUTION_HOST_ID)
  const groups = published.groups.filter((group) => group.id !== 'PR')
  const ids = new Set(groups.flatMap((group) => group.tabIds))
  return {
    ...published,
    groups,
    tabs: published.tabs.filter((tab) => ids.has(tab.id)),
    groupLayout: visibleGroupTree(published.groupLayout, new Set(groups.map((group) => group.id)))
  }
}

function onWire(command: WindowLayoutCommand) {
  const encoded = { ...layoutCommandForWire(command), workspace: WS }
  expect(SetGroupRatiosCommand.safeParse(encoded).success).toBe(false)
  const parsed = LayoutApplyParams.parse({ command: encoded }).command
  if (parsed.type !== 'setGroupRatios') {
    throw new Error('guarded ratio did not normalize')
  }
  return parsed
}

function capture(model: WorkspaceLayoutModel, view = VIEW) {
  const frame = frameOf(model)
  const drawn = withoutOtherDesktopsOwnTabs(frame, view.ownHostClientId, view.hides)
  const raw = {
    type: 'setGroupRatios' as const,
    ratios: [splitRatioIntentAt(drawn.groupLayout!, '', 0.3)!]
  }
  const wire = onWire(
    translateDrawnGroupRatios(raw, frame, {
      view,
      worktreeId: WS,
      browserTabs: frame.browserTabs
    })
  )
  return { raw, wire }
}

it.each(['outer', 'leading'] as const)(
  'persists only the drawn divider past an %s hidden group',
  (placement) => {
    const { ctx, model } = fixture(placement)
    const { raw, wire } = capture(model)
    expect(applyLayoutCommand(model, { ...raw, workspace: WS }, ctx)).toEqual({
      ok: false,
      code: 'group_set_changed'
    })
    expect(wire.ratios).toEqual([
      {
        path: placement === 'outer' ? 'first' : '',
        ratio: 0.3,
        split: { direction: 'horizontal', first: placement === 'outer' ? 'A' : 'H', second: 'B' },
        drawn: { first: 'A', second: 'B', browserView: VIEW }
      }
    ])
    const applied = applyLayoutCommand(model, wire, ctx)
    if (!applied.ok) {
      throw new Error(applied.code)
    }
    expect(applied.model.workspaces[WS]!.groupLayout).toEqual(
      placement === 'outer'
        ? split(split(leaf('A'), leaf('B'), 0.3), leaf('H'), 0.7)
        : split(split(leaf('H'), leaf('A'), 0.5), leaf('B'), 0.3)
    )
  }
)

it('retains the original anchor guard across wire and owner projections', () => {
  const { ctx, model } = fixture('leading', true, true)
  const { wire } = capture(model)
  const owner = {
    ...ctx,
    visibility: { tab: (tab: { kind: string }) => tab.kind !== 'pull-request' }
  }
  expect(applyLayoutCommand(model, wire, owner).ok).toBe(true)
  const closed = build(ctx, [{ type: 'closeEmptyGroup', workspace: WS, groupId: 'A' }], model).model
  expect(applyLayoutCommand(closed, wire, owner)).toEqual({ ok: false, code: 'group_set_changed' })
})

it.each([
  ['foreign own tab', 'desktopOnly', 'other', true, 'leading', false],
  ['own tab', 'desktopOnly', 'sender', true, 'leading', true],
  ['shared browser tab', 'desktopOnly', 'other', false, 'leading', true],
  ['local hosted tab', 'everyHosted', 'other', false, 'leading', false],
  ['local own tab', 'everyHosted', 'sender', false, 'leading', true],
  ['unpruned tree', 'desktopOnly', 'other', true, 'none', false]
] as const)(
  'validates anchor visibility after an empty group receives a %s',
  (_, hides, host, desktopOnly, hidden, accepted) => {
    const { ctx, model } = fixture(hidden, true)
    const view = { ownHostClientId: 'sender', hides }
    const { raw, wire } = capture(model, view)
    expect(applyLayoutCommand(model, wire, ctx).ok).toBe(true)
    const changed = build(
      ctx,
      [
        {
          type: 'openBrowserTab',
          workspace: WS,
          groupId: 'A',
          pageId: 'new-page',
          clientHost: {
            browserHostClientId: host,
            ...(desktopOnly ? { desktopOnly: true } : {}),
            savedAt: 1
          }
        }
      ],
      model
    ).model
    const applied = applyLayoutCommand(changed, wire, ctx)
    expect(applied.ok).toBe(accepted)
    if (applied.ok) {
      expect(applied.model.workspaces[WS]!.groupLayout).toMatchObject({ type: 'split', ratio: 0.3 })
    }
    if (!accepted) {
      const frame = frameOf(changed)
      const late = onWire(
        translateDrawnGroupRatios(raw, frame, {
          view,
          worktreeId: WS,
          browserTabs: frame.browserTabs
        })
      )
      expect(applyLayoutCommand(changed, late, ctx)).toEqual({
        ok: false,
        code: 'group_set_changed'
      })
    }
  }
)

it.each(['empty', 'browser', 'own-browser'] as const)(
  'accepts a resize after an optimistic %s group close ahead of its frame',
  (kind) => {
    const { ctx, model: initial } = fixture('none')
    const model = build(
      ctx,
      [
        kind === 'empty'
          ? {
              type: 'createEmptyGroup',
              workspace: WS,
              groupId: 'X',
              split: { besideGroupId: 'A', direction: 'left' }
            }
          : {
              type: 'openBrowserTab',
              workspace: WS,
              groupId: 'X',
              tabId: 'x-tab',
              browserTabId: 'x',
              pageId: 'x-page',
              split: { besideGroupId: 'A', direction: 'left' },
              ...(kind === 'own-browser'
                ? { clientHost: { ...OTHER, browserHostClientId: 'sender' } }
                : {})
            }
      ],
      initial
    ).model
    const frame = frameOf(model)
    const closed = build(
      ctx,
      [
        kind === 'empty'
          ? { type: 'closeEmptyGroup', workspace: WS, groupId: 'X' }
          : { type: 'closeTabs', workspace: WS, tabIds: ['x-tab'] }
      ],
      model
    ).model
    const release = holdDrawnTabs([
      { workspace: WS, ids: [kind === 'empty' ? 'X' : 'x-tab'], groupLayout: true }
    ])
    try {
      const raw = capture(closed).raw
      const wire = onWire(
        translateDrawnGroupRatios(raw, frame, {
          view: VIEW,
          worktreeId: WS,
          browserTabs: closed.workspaces[WS]!.browserTabs
        })
      )
      expect(wire.ratios?.[0]?.split).toEqual({ direction: 'horizontal', first: 'A', second: 'B' })
      const applied = applyLayoutCommand(closed, wire, ctx)
      if (!applied.ok) {
        throw new Error(applied.code)
      }
      expect(applied.model.workspaces[WS]!.groupLayout).toEqual(split(leaf('A'), leaf('B'), 0.3))
    } finally {
      release()
    }
  }
)
