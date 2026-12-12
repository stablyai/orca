import type { MutableRefObject } from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { SpeechModelState } from '../../../../../shared/speech/speech-types'
import type { SourceControlAiSettings } from '../../../../../shared/source-control/ai/settings/source-control-ai-settings-types'
import { normalizeSourceControlAiSettings } from '../../../../../shared/source-control/ai/settings/source-control-ai-settings'
import { getDefaultVoiceSettings } from '../../../../../shared/orca-profiles/constants'
import type {
  SettingsNavSection,
  SettingsNavTarget
} from '@/components/settings/navigation/settings-navigation-types'
import type { SettingsDeepLinkTargetWatch } from './settings-deep-link-target-watcher'
import { botSettingsSectionId } from '../bots/bot-settings-section-ids'
import { cancelSettingsListReveal } from '../section-layout/settings-list-scroll'
import { parseSettingsTitleTargetId } from '../section-layout/settings-target-highlight'
import {
  parseGeneralSubPageEntryTargetId,
  resolveGeneralSubPageEntryRowId
} from '../general/general-setting-anchors'

export const SETTINGS_NAV_GROUPS = [
  {
    id: 'capabilities',
    titleKey: 'auto.components.settings.Settings.23c6874fdf',
    titleDefault: 'AI Capabilities'
  },
  { id: 'setup', titleKey: 'auto.components.settings.Settings.9abb9be3bc', titleDefault: 'Set Up' },
  {
    id: 'workflows',
    titleKey: 'auto.components.settings.Settings.e1578cd4bc',
    titleDefault: 'Workflows'
  },
  {
    id: 'interface',
    titleKey: 'auto.components.settings.Settings.8bd117d669',
    titleDefault: 'Interface'
  },
  {
    id: 'remote',
    titleKey: 'auto.components.settings.Settings.23931df7e8',
    titleDefault: 'Remote Hosts'
  },
  {
    id: 'security',
    titleKey: 'auto.components.settings.Settings.084d8fac5b',
    titleDefault: 'Privacy & Security'
  },
  {
    id: 'advanced',
    titleKey: 'auto.components.settings.Settings.1c87f8d024',
    titleDefault: 'Advanced'
  },
  {
    id: 'experimental',
    titleKey: 'auto.components.settings.Settings.8b017f2506',
    titleDefault: 'Experimental'
  },
  // Last, so it sits directly above Projects, as bots sit above the projects in the sidebar.
  { id: 'bots', titleKey: 'settings.bots.title', titleDefault: 'Bots' }
] as const

export type SettingsNavGroupDefinition = (typeof SETTINGS_NAV_GROUPS)[number]

const SETTINGS_NAV_GROUP_BY_ID = new Map<string, SettingsNavGroupDefinition>(
  SETTINGS_NAV_GROUPS.map((group) => [group.id, group])
)

export const SHORTCUTS_ESCAPE_CONFIRM_TOAST_ID = 'shortcuts-escape-confirm'
export const SHORTCUTS_ESCAPE_CONFIRM_WINDOW_MS = 2200
export const SETTINGS_TARGET_HIGHLIGHT_MS = 3_000

export function getSettingsSectionId(
  pane: SettingsNavTarget,
  repoId: string | null,
  repoIdToRepresentative: Map<string, string>,
  sectionId?: string
): string {
  if (pane === 'bots' && sectionId) {
    return botSettingsSectionId(sectionId)
  }
  if (pane === 'repo' && repoId) {
    // Each project has one pane; map every host’s repo ID to its representative.
    return `repo-${repoIdToRepresentative.get(repoId) ?? repoId}`
  }
  return pane
}

export function getFallbackVisibleSection(
  sections: SettingsNavSection[]
): SettingsNavSection | undefined {
  return sections.at(0)
}

export function getSettingsNavGroupDefinitionsForSearch(
  sections: readonly SettingsNavSection[],
  query: string
): readonly SettingsNavGroupDefinition[] {
  if (query.trim() === '') {
    return SETTINGS_NAV_GROUPS
  }
  const seenGroupIds = new Set<string>()
  return sections.flatMap((section) => {
    if (section.id.startsWith('repo-') || seenGroupIds.has(section.group)) {
      return []
    }
    const group = SETTINGS_NAV_GROUP_BY_ID.get(section.group)
    if (!group) {
      return []
    }
    seenGroupIds.add(section.group)
    return [group]
  })
}

export function hasReadyVoiceModel(
  settings: GlobalSettings,
  modelStates: readonly SpeechModelState[]
): boolean {
  const voiceSettings = settings.voice ?? getDefaultVoiceSettings()
  if (
    voiceSettings.sttModel !== '' &&
    modelStates.some((state) => state.id === voiceSettings.sttModel && state.status === 'ready')
  ) {
    return true
  }
  return modelStates.some((state) => state.status === 'ready')
}

export function getSettingsScrollTarget(
  sectionId: string,
  container?: HTMLElement | null
): HTMLElement | null {
  // A sub-page title hit stands for that page's first row.
  const entryRowId = resolveGeneralSubPageEntryRowId(sectionId)
  if (entryRowId !== null) {
    return getSettingsScrollTarget(entryRowId, container)
  }
  const title = parseSettingsTitleTargetId(sectionId)
  if (title !== null) {
    return (
      (container ?? document).querySelector<HTMLElement>(
        `[data-settings-search-title="${CSS.escape(title)}"]`
      ) ?? (container ? findSettingsRowByVisibleTitle(title, container) : null)
    )
  }
  return (
    container?.querySelector<HTMLElement>(`[data-settings-section="${CSS.escape(sectionId)}"]`) ??
    document.getElementById(sectionId)
  )
}

// Rows not wrapped in SearchableSetting are found by the label they render.
function findSettingsRowByVisibleTitle(title: string, root: HTMLElement): HTMLElement | null {
  const wanted = title.trim().toLowerCase()
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const element = node.parentElement
    // The pane's own h2 heading is not a setting row.
    if (node.textContent?.trim().toLowerCase() !== wanted || !element || element.closest('h2')) {
      continue
    }
    // A group title stands for its whole card, not the heading text.
    const groupCard = element
      .closest('[data-settings-group-heading]')
      ?.closest('[data-settings-group]')
      ?.querySelector<HTMLElement>('[data-settings-group-card]')
    // Free-form card content has no row; the card stands in rather than the bare label.
    return (
      groupCard ??
      element.closest<HTMLElement>('[data-settings-row]') ??
      element.closest<HTMLElement>('[data-settings-group-card]') ??
      element
    )
  }
  return null
}

function hasNestedScroller(target: HTMLElement, container: HTMLElement): boolean {
  for (let node = target.parentElement; node && node !== container; node = node.parentElement) {
    const overflowY = getComputedStyle(node).overflowY
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) {
      return true
    }
  }
  return false
}

export function scrollSubsectionIntoView(targetId: string, container?: HTMLElement | null): void {
  cancelSettingsListReveal()
  // Whole-pane swaps need inner scrolling only when the pane exceeds the viewport.
  const target = getSettingsScrollTarget(targetId, container)
  if (!target) {
    return
  }
  // A target inside its own scroll area (the Shortcuts list) needs every scroller moved, not just the page.
  if (!container || hasNestedScroller(target, container)) {
    target.scrollIntoView({ block: container ? 'center' : 'start' })
    return
  }
  // A hit on a sub-page's title opens the page at its top, wide or compact, so its first heading shows in
  // full under the header. An explicit target, even the page's first row, is revealed below.
  if (parseGeneralSubPageEntryTargetId(targetId) !== null) {
    container.scrollTo({ top: 0 })
    return
  }
  const containerRect = container.getBoundingClientRect()
  const targetRect = target.getBoundingClientRect()
  const targetTop = targetRect.top - containerRect.top + container.scrollTop
  const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight)
  // A target that fits in the pane is revealed whole (its control included); only a target taller than the
  // whole pane, which can never be fully visible, settles for filling half the pane.
  const fitsPane = targetRect.height <= container.clientHeight
  // Compact sub-pages: a target visible that way from the top arrives at scroll zero with the back row. Any
  // deeper target wins over the back row, so it is never left off-screen.
  const backRow = container.querySelector<HTMLElement>('[data-settings-back-row]')
  if (backRow && backRow.getClientRects().length > 0) {
    const shownFromTop = fitsPane ? targetRect.height : container.clientHeight / 2
    if (targetTop + shownFromTop <= container.clientHeight) {
      container.scrollTo({ top: 0 })
      return
    }
  }
  // Keep a 16px lead above the target, less when that lead would push a fitting target's bottom out of view.
  const lead = fitsPane ? Math.min(16, container.clientHeight - targetRect.height) : 16
  container.scrollTo({ top: Math.min(Math.max(0, targetTop - lead), maxScrollTop) })
}

function nearestVerticalScroller(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node)
    if (overflowY === 'auto' || overflowY === 'scroll') {
      return node
    }
  }
  return null
}

/**
 * Centers the active nav item in the scroller that holds it when it is out of view: the nav list in wide
 * Settings, the drawer in compact Settings (its sticky head excluded). Only that scroller moves.
 */
export function scrollActiveSettingsNavItemIntoView(container: HTMLElement | null): void {
  const active = container?.querySelector<HTMLElement>('[data-current="true"]')
  const scroller = active ? nearestVerticalScroller(active) : null
  if (!active || !scroller) {
    return
  }
  const scrollerRect = scroller.getBoundingClientRect()
  const head = scroller.querySelector<HTMLElement>('[data-settings-drawer-head]')
  const top =
    head && getComputedStyle(head).position === 'sticky'
      ? Math.max(scrollerRect.top, head.getBoundingClientRect().bottom)
      : scrollerRect.top
  const activeRect = active.getBoundingClientRect()
  if (activeRect.top >= top && activeRect.bottom <= scrollerRect.bottom) {
    return
  }
  // Why not scrollIntoView: it also scrolls clipped ancestors, which shifted the whole Settings page up
  // (header off-screen) when the active item sat near the end of a short window.
  const visibleHeight = scrollerRect.bottom - top
  scroller.scrollTop += activeRect.top - top - (visibleHeight - activeRect.height) / 2
}

export function readSourceControlAiSettings(settings: GlobalSettings): SourceControlAiSettings {
  return normalizeSourceControlAiSettings(settings.sourceControlAi, settings.commitMessageAi)
}

export function cancelPendingSettingsSubsectionScrollFrame(
  frameRef: MutableRefObject<number | null>
): void {
  if (frameRef.current !== null) {
    cancelAnimationFrame(frameRef.current)
    frameRef.current = null
  }
}

export function scheduleSettingsSubsectionScroll(
  frameRef: MutableRefObject<number | null>,
  scroll: () => void
): void {
  scroll()
  cancelPendingSettingsSubsectionScrollFrame(frameRef)
  let completed = false
  let frameId: number | undefined
  frameId = requestAnimationFrame(() => {
    completed = true
    if (frameRef.current === frameId) {
      frameRef.current = null
    }
    scroll()
  })
  if (!completed) {
    frameRef.current = frameId
  }
}

export function cancelPendingSettingsDeepLinkTargetWatch(
  watchRef: MutableRefObject<SettingsDeepLinkTargetWatch | null>
): void {
  watchRef.current?.cancel()
  watchRef.current = null
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  if (target.isContentEditable) {
    return true
  }
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}
