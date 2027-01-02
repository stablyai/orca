import type { MutableRefObject } from 'react'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { SpeechModelState } from '#shared/speech/speech-types'
import type { SourceControlAiSettings } from '#shared/source-control/ai/settings/source-control-ai-settings-types'
import { normalizeSourceControlAiSettings } from '#shared/source-control/ai/settings/source-control-ai-settings'
import { getDefaultVoiceSettings } from '#shared/orca-profiles/constants'
import type {
  SettingsNavSection,
  SettingsNavTarget
} from '@/components/settings/navigation/settings-navigation-types'
import type { SettingsDeepLinkTargetWatch } from './settings-deep-link-target-watcher'
import { isBotWorkChoicesRowId } from '@/lib/bots/settings/bot-work-choices-row-id'
import { botSettingsSectionId } from '../bots/bot-settings-section-ids'
import { cancelSettingsListReveal } from '../section-layout/settings-list-scroll'
import { parseSettingsTitleTargetId } from '../section-layout/settings-target-highlight'

export const SHORTCUTS_ESCAPE_CONFIRM_TOAST_ID = 'shortcuts-escape-confirm'
export const SHORTCUTS_ESCAPE_CONFIRM_WINDOW_MS = 2200
export const SETTINGS_TARGET_HIGHLIGHT_MS = 3_000

export function getSettingsSectionId(
  pane: SettingsNavTarget,
  repoId: string | null,
  repoIdToRepresentative: Map<string, string>,
  sectionId?: string
): string {
  if (pane === 'bots' && sectionId && !isBotWorkChoicesRowId(sectionId)) {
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
  const title = parseSettingsTitleTargetId(sectionId)
  if (title !== null) {
    const activeId = container?.dataset.settingsActiveSection
    const root = activeId
      ? container?.querySelector<HTMLElement>(`[data-settings-section="${CSS.escape(activeId)}"]`)
      : (container ?? document)
    if (!root) {
      return null
    }
    return (
      root.querySelector<HTMLElement>(`[data-settings-search-title="${CSS.escape(title)}"]`) ??
      (root instanceof HTMLElement ? findSettingsRowByVisibleTitle(title, root) : null)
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

function ancestorsWithin(target: HTMLElement, container: HTMLElement): HTMLElement[] {
  const ancestors: HTMLElement[] = []
  for (let node = target.parentElement; node && node !== container; node = node.parentElement) {
    ancestors.push(node)
  }
  return ancestors
}

/** The scroll areas around a target within the page, such as the Shortcuts list. */
function nestedScrollers(target: HTMLElement, container: HTMLElement): HTMLElement[] {
  return ancestorsWithin(target, container).filter((node) => {
    const overflowY = getComputedStyle(node).overflowY
    return (overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight
  })
}

export function scrollSubsectionIntoView(
  targetId: string,
  container?: HTMLElement | null,
  scrollMode: 'always' | 'if-needed' = 'always'
): void {
  cancelSettingsListReveal()
  // Whole-pane swaps need inner scrolling only when the pane exceeds the viewport.
  const target = getSettingsScrollTarget(targetId, container)
  if (!target) {
    return
  }
  // A target inside its own scroll area needs every scroller moved, not just the page.
  if (!container || nestedScrollers(target, container).length > 0) {
    target.scrollIntoView({ block: container ? 'center' : 'start' })
    return
  }
  const containerRect = container.getBoundingClientRect()
  const targetRect = target.getBoundingClientRect()
  // Keep the group's context when a search result, or a row a notice names, is already in view.
  if (
    scrollMode === 'if-needed' &&
    (parseSettingsTitleTargetId(targetId) !== null || isBotWorkChoicesRowId(targetId)) &&
    targetRect.top >= containerRect.top &&
    targetRect.bottom <= containerRect.bottom
  ) {
    return
  }
  const targetTop = targetRect.top - containerRect.top + container.scrollTop
  const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight)
  container.scrollTo({ top: Math.min(Math.max(0, targetTop - 16), maxScrollTop) })
}

/** A signal that ends with the user's next input, so a late scroll never fights their own. */
export function abortOnUserInput(): AbortController {
  const controller = new AbortController()
  const { signal } = controller
  for (const input of ['wheel', 'pointerdown', 'keydown']) {
    window.addEventListener(input, () => controller.abort(), { capture: true, signal })
  }
  return controller
}

/** Scrolls to a cut-off row again, once the sections opening around it have their full height. */
export async function rescrollOpenedSettingsTarget(
  targetId: string,
  container: HTMLElement | null,
  signal: AbortSignal
): Promise<void> {
  const target = getSettingsScrollTarget(targetId, container)
  // Why wait: a busy first render starts the opening later than any fixed delay expects.
  const opening = document.getAnimations().filter(({ effect }) => {
    const element = effect instanceof KeyframeEffect ? effect.target : null
    // An endless animation never finishes.
    const ends = effect?.getComputedTiming().endTime !== Infinity
    return ends && element !== target && element?.contains(target)
  })
  await Promise.allSettled(opening.map((animation) => animation.finished))
  if (signal.aborted || !target || !container) {
    return
  }
  const targetRect = target.getBoundingClientRect()
  const containerRect = container.getBoundingClientRect()
  if (targetRect.top < containerRect.top || targetRect.bottom > containerRect.bottom) {
    scrollSubsectionIntoView(targetId, container)
  }
}

/** Keeps an agent's row in view until `signal` ends it. Its list opens late, fills up, and loses the agents that
 *  turn out to be installed. */
export function keepAgentSettingsRowInView(
  targetId: string,
  container: HTMLElement | null,
  signal: AbortSignal
): void {
  const row = getSettingsScrollTarget(targetId, container)
  if (!row || !container) {
    return
  }
  const observer = new ResizeObserver(() => {
    const target = getSettingsScrollTarget(targetId, container)
    if (!target) {
      return
    }
    const { top, bottom } = target.getBoundingClientRect()
    const isCutOff = [container, ...nestedScrollers(target, container)].some((scroller) => {
      const box = scroller.getBoundingClientRect()
      return top < box.top || bottom > box.bottom
    })
    if (isCutOff) {
      scrollSubsectionIntoView(targetId, container)
    }
  })
  ancestorsWithin(row, container).forEach((node) => observer.observe(node))
  signal.addEventListener('abort', () => observer.disconnect())
}

export function scrollActiveSettingsNavItemIntoView(container: HTMLElement | null): void {
  const active = container?.querySelector<HTMLElement>('[data-current="true"]')
  if (!container || !active) {
    return
  }
  const containerRect = container.getBoundingClientRect()
  const activeRect = active.getBoundingClientRect()
  const coveredBottom = Number.parseFloat(getComputedStyle(container).scrollPaddingBottom) || 0
  if (
    activeRect.top >= containerRect.top &&
    activeRect.bottom <= containerRect.bottom - coveredBottom
  ) {
    return
  }
  active.scrollIntoView({ block: 'center' })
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
