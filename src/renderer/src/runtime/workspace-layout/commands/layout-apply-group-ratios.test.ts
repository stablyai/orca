import { expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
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
          }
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
