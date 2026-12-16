import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { SettingsSearchEntry } from '../../search/settings-search'
import { translateSearchKeyword } from '../../search/settings-search-keywords'

export function getBrowserLinkRoutingShortcutLabel(
  platform: { isMac: boolean },
  t: Translate = translate
): string {
  return platform.isMac
    ? t('auto.components.settings.BrowserLinkRoutingSetting.shortcutMac', '⇧⌘-click')
    : t('auto.components.settings.BrowserLinkRoutingSetting.shortcutOther', 'Shift+Ctrl+click')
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
      'Open web links in Orca. Sign-in pages still use your system browser.'
    )
  }
  return t(
    'auto.components.settings.BrowserLinkRoutingSetting.description',
    'Open web links in Orca. Sign-in pages and {{shortcut}} use your system browser.',
    { shortcut: getBrowserLinkRoutingShortcutLabel(platform, t) }
  )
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
    isMac
  }: {
    openLinksInApp: boolean
    isMac: boolean
  },
  t: Translate = translate
): string {
  const chord = isMac ? '⇧⌘' : 'Shift+Ctrl'
  return openLinksInApp
    ? t(
        'auto.components.settings.BrowserLinkRoutingModifierSetting.descriptionSystem',
        'Use {{chord}}+click to open a link in your system browser.',
        { chord }
      )
    : t(
        'auto.components.settings.BrowserLinkRoutingModifierSetting.descriptionOrca',
        'Use {{chord}}+click to open a link in Orca instead of your system browser.',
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
    'Open links from terminals, chats and Markdown without moving focus.'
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

export function getLinkPlacementSearchEntry(t: Translate = translate): SettingsSearchEntry {
  return {
    title: t('auto.components.settings.BrowserLinkPlacementSetting.title', 'Open links as'),
    description: t(
      'auto.components.settings.BrowserLinkPlacementSetting.description',
      'Split opens beside the current pane. Tab opens inside it.'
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
        'auto.components.settings.browser.search.linkPlacement.split',
        'split',
        undefined,
        t
      ),
      ...translateSearchKeyword(
        'auto.components.settings.browser.search.linkRoutingBackground.tab',
        'tab',
        undefined,
        t
      ),
      ...translateSearchKeyword(
        'auto.components.settings.browser.search.linkPlacement.group',
        'group',
        undefined,
        t
      )
    ]
  }
}

export function getLinkRoutingExistingTabSearchEntry(t: Translate = translate): SettingsSearchEntry {
  return {
    title: t(
      'auto.components.settings.BrowserLinkRoutingExistingTabSetting.title',
      'Open links in the current browser tab'
    ),
    description: t(
      'auto.components.settings.BrowserLinkRoutingExistingTabSetting.description',
      'Links from the terminal, chat, and markdown load in the browser tab you used last instead of a new tab or split.'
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
        'auto.components.settings.browser.search.linkRoutingExistingTab.reuse',
        'reuse',
        undefined,
        t
      ),
      ...translateSearchKeyword(
        'auto.components.settings.browser.search.linkRoutingExistingTab.split',
        'split',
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
