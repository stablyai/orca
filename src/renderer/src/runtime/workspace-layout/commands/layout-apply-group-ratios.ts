import { translateGroupRatioIntents } from '../../../../../shared/workspace-layout/client-views/workspace-layout-client-command'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WindowLayoutCommand } from './layout-apply-send'
import { layoutFrameWorkspace } from '../frames/layout-frame-workspaces'
import { readBrowserClientHostId } from '../../browser/client-hosting/browser-client-host-identity'
import type { BrowserTabVisibility } from '../../../../../shared/browser/client-hosting/browser-tab-visibility'

export function translateLocalGroupRatios(
  worktreeId: string,
  command: WindowLayoutCommand,
  groups: readonly { id: string }[] | undefined
): WindowLayoutCommand {
  return command.type === 'setGroupRatios'
    ? translateDrawnGroupRatios(command, layoutFrameWorkspace(worktreeId), groups, {
        ownHostClientId: readBrowserClientHostId(),
        hides: 'everyHosted'
      })
    : command
}

/** Hidden groups collapse the drawn tree; main still addresses the published tree. */
export function translateDrawnGroupRatios(
  command: WindowLayoutCommand,
  published: PublishedWorkspaceLayout | undefined,
  groups: readonly { id: string }[] | undefined,
  browserView?: BrowserTabVisibility
): WindowLayoutCommand {
  if (command.type !== 'setGroupRatios') {
    return command
  }
  let ratios = command.ratios
  if (published?.groupLayout && groups) {
    const visibleGroupIds = new Set(groups.map((group) => group.id))
    if (!published.groups.every((group) => visibleGroupIds.has(group.id))) {
      ratios = translateGroupRatioIntents(published.groupLayout, visibleGroupIds, ratios) ?? ratios
    }
  }
  const view: BrowserTabVisibility = browserView ?? {
    ownHostClientId: readBrowserClientHostId(),
    hides: 'desktopOnly'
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
