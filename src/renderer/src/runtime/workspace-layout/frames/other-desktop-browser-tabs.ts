// A paired desktop's own browser tab (its page in that desktop's webview) is recorded by the server but drawn only by that desktop (L315).

import { readBrowserClientHostId } from '../../browser/client-hosting/browser-client-host-identity'
import { translateGroupRatioIntents } from '../../../../../shared/workspace-layout/client-views/workspace-layout-client-command'
import { withoutHiddenBrowserTabs } from '../../../../../shared/workspace-layout/published-layout/hidden-browser-tabs'
import { filterUnknownServerTabKinds } from '../../../../../shared/workspace-layout/published-layout/server-layout-ids'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { SplitRatioIntent } from '../../../../../shared/workspace-layout/tab-groups/split-ratio-intents'
import { layoutFrameWorkspace } from './layout-frame-workspaces'

export type DrawnBrowserTabFacts = {
  readonly browserTabs: Readonly<Record<string, Readonly<Record<string, unknown>>>>
}

export type TranslateDrawnGroupRatiosOptions = {
  worktreeId: string
  hides: 'desktopOnly' | 'everyHosted'
  ownHostClientId: string | null
  filterUnknownKinds?: true
  browserTabsByWorktree?: Readonly<Record<string, readonly { readonly id: string }[]>>
  pendingBrowserTabIds?: readonly string[]
}

/** Main's own frames hide every tab another desktop hosts; a paired server's, only other desktops' own tabs. */
export function hostedTabsHiddenBy(target: RuntimeClientTarget): 'desktopOnly' | 'everyHosted' {
  return target.kind === 'local' ? 'everyHosted' : 'desktopOnly'
}

/**
 * Another desktop's own browser tab is that desktop's alone: this one never draws it. In this
 * desktop's own layout, any tab another desktop hosts is drawn by its client row instead.
 */
export function withoutOtherDesktopsOwnTabs(
  layout: PublishedWorkspaceLayout,
  ownHostClientId: string | null,
  hides: 'desktopOnly' | 'everyHosted' = 'desktopOnly',
  desktopFacts?: DrawnBrowserTabFacts,
  workspaceKey: string = layout.worktreeId
): PublishedWorkspaceLayout {
  let hidden: Set<string> | null = null
  for (const tab of layout.browserTabs) {
    const host = tab.clientHost
    if (!host || (!host.desktopOnly && hides !== 'everyHosted')) {
      continue
    }
    // A paired server retains placement, but only the desktop knows whether the page still exists.
    if (
      host.browserHostClientId !== ownHostClientId ||
      (desktopFacts &&
        host.desktopOnly &&
        !desktopFacts.browserTabs[workspaceKey]?.[tab.id] &&
        !layout.browserTabStates?.[tab.id] &&
        !layout.browserPagesByWorkspace?.[tab.id]?.length)
    ) {
      hidden ??= new Set()
      hidden.add(tab.id)
    }
  }
  return hidden ? withoutHiddenBrowserTabs(layout, hidden) : layout
}

function ownDesktopTabFacts(
  published: PublishedWorkspaceLayout,
  options: TranslateDrawnGroupRatiosOptions
): DrawnBrowserTabFacts | undefined {
  if (
    options.hides !== 'desktopOnly' ||
    options.browserTabsByWorktree === undefined ||
    !published.browserTabs.some(
      (tab) =>
        tab.clientHost?.desktopOnly &&
        tab.clientHost.browserHostClientId === options.ownHostClientId
    )
  ) {
    return undefined
  }
  const backed: Record<string, true> = {}
  for (const tab of options.browserTabsByWorktree[options.worktreeId] ?? []) {
    backed[tab.id] = true
  }
  for (const id of options.pendingBrowserTabIds ?? []) {
    backed[id] = true
  }
  return { browserTabs: { [options.worktreeId]: backed } }
}

/**
 * Translate `setGroupRatios` intents drawn from the renderer-pruned tree back into the unpruned
 * `published` tree before sending to main, so a hidden split group does not trigger
 * `group_set_changed`.
 */
export function translateDrawnGroupRatios<
  C extends { type: 'setGroupRatios'; ratios: SplitRatioIntent[] }
>(
  command: C,
  published: PublishedWorkspaceLayout | undefined,
  options: TranslateDrawnGroupRatiosOptions
): C {
  const canonical = published?.groupLayout
  if (!published || canonical?.type !== 'split') {
    return command
  }
  const afterBrowser = withoutOtherDesktopsOwnTabs(
    published,
    options.ownHostClientId,
    options.hides,
    ownDesktopTabFacts(published, options),
    options.worktreeId
  )
  const visible = options.filterUnknownKinds
    ? filterUnknownServerTabKinds(afterBrowser).layout
    : afterBrowser
  if (visible.groups.length === published.groups.length) {
    return command
  }
  const translated = translateGroupRatioIntents(
    canonical,
    new Set(visible.groups.map((group) => group.id)),
    command.ratios
  )
  return translated ? { ...command, ratios: translated } : command
}

/** Translate a local-target `setGroupRatios` command against this window's latest local frame. */
export function translateLocalGroupRatios<
  C extends { type: 'setGroupRatios'; ratios: SplitRatioIntent[] }
>(worktreeId: string, command: C): C {
  return translateDrawnGroupRatios(command, layoutFrameWorkspace(worktreeId), {
    worktreeId,
    hides: hostedTabsHiddenBy({ kind: 'local' }),
    ownHostClientId: readBrowserClientHostId()
  })
}

function isSetGroupRatiosCommand<C extends { type: string }>(
  command: C
): command is C & { type: 'setGroupRatios'; ratios: SplitRatioIntent[] } {
  return command.type === 'setGroupRatios'
}

/** Translate local `setGroupRatios`; every other layout command is sent unchanged. */
export function translateLocalLayoutApplyCommand<C extends { type: string }>(
  worktreeId: string,
  command: C
): C {
  return isSetGroupRatiosCommand(command) ? translateLocalGroupRatios(worktreeId, command) : command
}
