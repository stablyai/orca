import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { SettingsSearchEntry } from '../../search/settings-search'
import { translateSearchKeyword } from '../../search/settings-search-keywords'

export function getBrowserLinkRoutingShortcutLabel(platform: { isMac: boolean }): string {
  return platform.isMac ? '⇧⌘-click' : 'Shift+Ctrl+click'
}

// Modifier inversion changes always-copy; use complete localized variants because sentence suffixes cannot be safely stitched across locales.
export function getBrowserLinkRoutingDescription(
  platform: { isMac: boolean },
  modifierInverts = false,
  t: Translate = translate
): string {
  if (modifierInverts) {
    return t(
      'auto.components.settings.BrowserLinkRoutingSetting.descriptionBase',
      'Open http(s) links from anywhere in Orca in its built-in browser. Sign-in pages still open in your system browser.'
    )
  }
  return t(
    'auto.components.settings.BrowserLinkRoutingSetting.description',
    'Open http(s) links from anywhere in Orca in its built-in browser. Sign-in pages and {{shortcut}} always use your system browser.',
    { shortcut: getBrowserLinkRoutingShortcutLabel(platform) }
  )
}

/** Web client: these rows hang under its Link routing switch. Desktop: peers of Open links in the Links group. */
export function linkRoutingSubRowClass(desktopLinkMode: boolean): string | undefined {
  return desktopLinkMode ? undefined : 'ml-4 border-l border-border pl-4'
}

/** One copy source for the desktop "Open links" row and its settings-search entry. */
export function getBrowserOpenLinksCopy(
  platform: { isMac: boolean },
  t: Translate = translate
): { title: string; description: string; keywords: string[] } {
  return {
    title: t('components.settings.browser.openLinks.title', 'Open links'),
    // Stage 1 scope: Markdown and comments keep their own routing, so the copy doesn't promise them.
    description: t(
      'components.settings.browser.openLinks.description',
      'Links in chat, terminals and buttons. Localhost links on this computer open in the Orca browser.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.browser.search.2d2d995c58',
        'browser',
        undefined,
        t
      ),
      ...translateSearchKeyword(
        'auto.components.settings.browser.search.bea27bac4b',
        'links',
        undefined,
        t
      ),
      ...translateSearchKeyword(
        'components.settings.browser.openLinks.search.ask',
        'ask',
        undefined,
        t
      ),
      // The full option label, so searching the phrase the row shows still finds it.
      t('components.settings.browser.openLinks.ask', 'Ask each time'),
      ...translateSearchKeyword(
        'components.settings.browser.openLinks.search.system',
        'system browser',
        undefined,
        t
      ),
      // The nested "Open directly in" row renders inside this entry's search gate.
      ...translateSearchKeyword(
        'components.settings.browser.openLinks.openDirectlyIn',
        'Open directly in',
        undefined,
        t
      ),
      ...translateSearchKeyword(
        'auto.components.settings.browser.search.90425d313c',
        'shift',
        undefined,
        t
      ),
      platform.isMac ? 'cmd' : 'ctrl'
    ]
  }
}

/** Share destination copy with search, which indexes the alternate title because its routing mode is fixed to false. */
export function getLinkRoutingModifierTitle(
  openLinksInApp: boolean,
  t: Translate = translate
): string {
  return openLinksInApp
    ? t(
        'auto.components.settings.BrowserLinkRoutingModifierSetting.titleSystem',
        'Hold Shift to open in your web browser'
      )
    : t(
        'auto.components.settings.BrowserLinkRoutingModifierSetting.titleOrca',
        'Hold Shift to open in Orca'
      )
}

// Orca describes enabled inversion; while disabled the chord still opens the system browser.
export function getLinkRoutingModifierDescription(
  {
    openLinksInApp,
    isMac,
    asks = false
  }: {
    openLinksInApp: boolean
    isMac: boolean
    /** Ask each time: plain clicks ask, so only the chord's destination is described. */
    asks?: boolean
  },
  t: Translate = translate
): string {
  const chord = isMac ? '⇧⌘' : 'Shift+Ctrl'
  if (asks) {
    return openLinksInApp
      ? t(
          'components.settings.browser.openLinks.askModifierSystem',
          '{{chord}}+click opens a link in your system browser instead.',
          { chord }
        )
      : t(
          'components.settings.browser.openLinks.askModifierOrca',
          'When enabled, {{chord}}+click opens a link in Orca instead.',
          { chord }
        )
  }
  return openLinksInApp
    ? t(
        'auto.components.settings.BrowserLinkRoutingModifierSetting.descriptionSystem',
        'Links open in Orca, so {{chord}}+click sends one to your system browser instead.',
        { chord }
      )
    : t(
        'auto.components.settings.BrowserLinkRoutingModifierSetting.descriptionOrca',
        "Links open in your system browser. When enabled, {{chord}}+click opens one in Orca's built-in browser instead.",
        { chord }
      )
}

function getLinkRoutingBackgroundTitle(t: Translate = translate): string {
  return t(
    'auto.components.settings.BrowserLinkRoutingBackgroundSetting.title',
    'Open links in the background'
  )
}

function getLinkRoutingBackgroundDescription(t: Translate = translate): string {
  return t(
    'auto.components.settings.BrowserLinkRoutingBackgroundSetting.description',
    'Links from the terminal, chat, and markdown join the browser without taking focus from where you clicked.'
  )
}

export function getLinkRoutingBackgroundSearchEntry(t?: Translate): SettingsSearchEntry {
  return {
    title: getLinkRoutingBackgroundTitle(t),
    description: getLinkRoutingBackgroundDescription(t),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.browser.search.2d2d995c58',
        'browser',
        undefined,
        t
      ),
      ...translateSearchKeyword(
        'auto.components.settings.browser.search.bea27bac4b',
        'links',
        undefined,
        t
      ),
      ...translateSearchKeyword(
        'auto.components.settings.browser.search.linkRoutingBackground.background',
        'background',
        undefined,
        t
      ),
      ...translateSearchKeyword(
        'auto.components.settings.browser.search.linkRoutingBackground.focus',
        'focus',
        undefined,
        t
      ),
      ...translateSearchKeyword(
        'auto.components.settings.browser.search.linkRoutingBackground.tab',
        'tab',
        undefined,
        t
      )
    ]
  }
}
