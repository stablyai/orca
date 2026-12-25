import { translateGroupRatioIntents } from '../../../../../shared/workspace-layout/client-views/workspace-layout-client-command'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WindowLayoutCommand } from './layout-apply-send'
import { layoutFrameWorkspace } from '../frames/layout-frame-workspaces'
import { readBrowserClientHostId } from '../../browser/client-hosting/browser-client-host-identity'
import type { BrowserTabVisibility } from '../../../../../shared/browser/client-hosting/browser-tab-visibility'
import { withoutOtherDesktopsOwnTabs } from '../frames/other-desktop-browser-tabs'
import { filterUnknownServerTabKinds } from '../../../../../shared/workspace-layout/published-layout/server-layout-ids'
import { hasPendingBrowserTabFacts } from '../intents/layout-owner-pending-tab-facts'
import { isDrawnTabHeld } from '../intents/layout-owner-drawn-tab-holds'

type RatioSource = {
  view?: BrowserTabVisibility
  worktreeId?: string
  browserTabs?: readonly { id: string }[]
}

export function translateLocalGroupRatios(
  worktreeId: string,
  command: WindowLayoutCommand
): WindowLayoutCommand {
  return command.type === 'setGroupRatios'
    ? translateDrawnGroupRatios(command, layoutFrameWorkspace(worktreeId) ?? undefined, {
        view: { ownHostClientId: readBrowserClientHostId(), hides: 'everyHosted' },
        worktreeId
      })
    : command
}

/** Hidden groups collapse the drawn tree; main still addresses the published tree. */
export function translateDrawnGroupRatios(
  command: WindowLayoutCommand,
  published: PublishedWorkspaceLayout | undefined,
  source: RatioSource = {}
): WindowLayoutCommand {
  if (command.type !== 'setGroupRatios') {
    return command
  }
  const view: BrowserTabVisibility = source.view ?? {
    ownHostClientId: readBrowserClientHostId(),
    hides: 'desktopOnly'
  }
  let ratios = command.ratios
  if (published?.groupLayout) {
    const worktreeId = source.worktreeId ?? published.worktreeId
    const backed =
      view.hides === 'desktopOnly' &&
      source.browserTabs !== undefined &&
      published.browserTabs.some(
        (tab) =>
          tab.clientHost?.desktopOnly && tab.clientHost.browserHostClientId === view.ownHostClientId
      )
        ? Object.fromEntries([
            ...source.browserTabs.map((tab) => [tab.id, true]),
            ...published.tabs.flatMap((tab) =>
              tab.kind === 'browser' &&
              (isDrawnTabHeld(worktreeId, tab.id) ||
                hasPendingBrowserTabFacts(worktreeId, tab.id, tab.entityId))
                ? [[tab.entityId, true]]
                : []
            )
          ])
        : undefined
    const shown = filterUnknownServerTabKinds(
      withoutOtherDesktopsOwnTabs(
        published,
        view.ownHostClientId,
        view.hides,
        backed ? { browserTabs: { [worktreeId]: backed } } : undefined,
        worktreeId
      )
    ).layout
    if (shown.groups.length < published.groups.length) {
      ratios =
        translateGroupRatioIntents(
          published.groupLayout,
          new Set(shown.groups.map((group) => group.id)),
          ratios
        ) ?? ratios
    }
  }
  return {
    ...command,
    ratios: ratios.map((intent, index) => {
      const drawn = intent.drawn ?? command.ratios[index]?.split
      return drawn
        ? {
            ...intent,
            drawn: {
              first: drawn.first,
              second: drawn.second,
              browserView: intent.drawn?.browserView ?? view
            }
          }
        : intent
    })
  }
}
