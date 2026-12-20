import { expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { SetGroupRatiosCommand } from '../../../../../shared/rpc-contract/workspace-layout/workspace-layout-ratio-params'
import { visibleGroupTree } from '../../../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import {
  build,
  testContext,
  WS
} from '../../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { publishWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { splitRatioIntentAt } from '../../../../../shared/workspace-layout/tab-groups/split-ratio-intents'
import { applyLayoutCommand } from '../../../../../shared/workspace-layout/workspace-layout-commands'
import { withoutOtherDesktopsOwnTabs } from '../frames/other-desktop-browser-tabs'
import { translateDrawnGroupRatios } from './layout-apply-group-ratios'

it.each(['outer', 'leading'] as const)(
  'persists only the drawn divider past an %s hidden group',
  (placement) => {
    const ctx = testContext()
    const { model } = build(ctx, [
      { type: 'openBrowserTab', workspace: WS, groupId: 'g1', pageId: 'p1' },
      {
        type: 'openBrowserTab',
        workspace: WS,
        groupId: 'g2',
        pageId: 'p2',
        split: { besideGroupId: 'g1', direction: 'right' }
      },
      {
        type: 'openBrowserTab',
        workspace: WS,
        groupId: 'hidden',
        pageId: 'ph',
        split:
          placement === 'outer'
            ? { besideGroupId: 'g1', besideLastGroupId: 'g2', direction: 'right' }
            : { besideGroupId: 'g1', direction: 'left' },
        clientHost: { browserHostClientId: 'other-desktop', desktopOnly: true, savedAt: 1 }
      },
      { type: 'setGroupRatios', workspace: WS, ratios: [{ path: '', ratio: 0.7 }] }
    ])
    const published = publishWorkspaceLayout(model.workspaces[WS]!, LOCAL_EXECUTION_HOST_ID)
    const drawn = withoutOtherDesktopsOwnTabs(published, 'this-desktop')
    const command = {
      type: 'setGroupRatios' as const,
      ratios: [splitRatioIntentAt(drawn.groupLayout!, '', 0.3)!]
    }
    expect(applyLayoutCommand(model, { ...command, workspace: WS }, ctx)).toEqual({
      ok: false,
      code: 'group_set_changed'
    })
    const translated = translateDrawnGroupRatios(command, published, drawn.groups)
    expect(translated).toEqual({
      type: 'setGroupRatios',
      ratios: [
        {
          path: placement === 'outer' ? 'first' : '',
          ratio: 0.3,
          split: {
            direction: 'horizontal',
            first: placement === 'outer' ? 'g1' : 'hidden',
            second: 'g2'
          },
          ...(placement === 'leading' ? { drawn: { first: 'g1', second: 'g2' } } : {})
        }
      ]
    })
    const applied = applyLayoutCommand(model, { ...translated, workspace: WS }, ctx)
    expect(applied.ok).toBe(true)
    if (!applied.ok) {
      throw new Error(applied.code)
    }
    const leaf = (groupId: string) => ({ type: 'leaf', groupId })
    expect(applied.model.workspaces[WS]!.groupLayout).toEqual(
      placement === 'outer'
        ? {
            type: 'split',
            direction: 'horizontal',
            ratio: 0.7,
            first: {
              type: 'split',
              direction: 'horizontal',
              ratio: 0.3,
              first: leaf('g1'),
              second: leaf('g2')
            },
            second: leaf('hidden')
          }
        : {
            type: 'split',
            direction: 'horizontal',
            ratio: 0.3,
            first: {
              type: 'split',
              direction: 'horizontal',
              ratio: 0.5,
              first: leaf('hidden'),
              second: leaf('g1')
            },
            second: leaf('g2')
          }
    )
    const stale = {
      ...command,
      ratios: [
        {
          ...command.ratios[0]!,
          split: { direction: 'horizontal', first: 'removed', second: 'g2' }
        }
      ]
    }
    const refused = translateDrawnGroupRatios(stale, published, drawn.groups)
    expect(applyLayoutCommand(model, { ...refused, workspace: WS }, ctx)).toEqual({
      ok: false,
      code: 'group_set_changed'
    })
  }
)

it('refuses a resize when the original visible anchor closes before owner commit', () => {
  const ctx = testContext()
  const { model } = build(ctx, [
    {
      type: 'openBrowserTab',
      workspace: WS,
      groupId: 'H',
      pageId: 'h',
      clientHost: { browserHostClientId: 'other', desktopOnly: true, savedAt: 1 }
    },
    {
      type: 'createEmptyGroup',
      workspace: WS,
      groupId: 'A',
      split: { besideGroupId: 'H', direction: 'right' }
    },
    {
      type: 'openBrowserTab',
      workspace: WS,
      groupId: 'B',
      pageId: 'b',
      split: { besideGroupId: 'H', besideLastGroupId: 'A', direction: 'right' }
    },
    {
      type: 'openEditorTab',
      workspace: WS,
      groupId: 'PR',
      fileId: 'pr-view',
      contentType: 'pull-request',
      split: { besideGroupId: 'H', direction: 'left' }
    }
  ])
  const published = publishWorkspaceLayout(model.workspaces[WS]!, LOCAL_EXECUTION_HOST_ID)
  const groups = published.groups.filter((group) => group.id !== 'PR')
  const received = {
    ...published,
    groups,
    groupLayout: visibleGroupTree(published.groupLayout, new Set(groups.map((group) => group.id)))
  }
  const drawn = withoutOtherDesktopsOwnTabs(received, 'own')
  const command = translateDrawnGroupRatios(
    {
      type: 'setGroupRatios',
      ratios: [splitRatioIntentAt(drawn.groupLayout!, '', 0.3)!]
    },
    received,
    drawn.groups
  )
  const wire = SetGroupRatiosCommand.parse({ ...command, workspace: WS })
  expect(wire.ratios?.[0]?.drawn).toEqual({ first: 'A', second: 'B' })
  const owner = {
    ...ctx,
    visibility: { tab: (tab: { kind: string }) => tab.kind !== 'pull-request' }
  }
  const live = applyLayoutCommand(model, wire, owner)
  expect(live.ok).toBe(true)
  if (!live.ok) {
    throw new Error(live.code)
  }
  expect(live.model.workspaces[WS]!.groupLayout).toMatchObject({ type: 'split', ratio: 0.3 })
  const closed = applyLayoutCommand(
    model,
    { type: 'closeEmptyGroup', workspace: WS, groupId: 'A' },
    ctx
  )
  if (!closed.ok) {
    throw new Error(closed.code)
  }
  expect(applyLayoutCommand(closed.model, wire, owner)).toEqual({
    ok: false,
    code: 'group_set_changed'
  })
})
