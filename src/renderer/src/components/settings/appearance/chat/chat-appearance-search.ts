import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { searchKeywords } from '../../search/settings-search-keywords'
import type { SettingsSearchEntry } from '../../search/settings-search'
import { formatPrimaryShortcutLabel } from '@/lib/keyboard/useShortcutLabel'

export function chatTerminalControlledHint(t: Translate = translate): string {
  return t('settings.appearance.chat.terminalControlledHint', 'Set by terminal interface.')
}

export function chatTerminalControlledTooltip(t: Translate = translate): string {
  return t(
    'settings.appearance.chat.terminalControlledTooltip',
    'Turn off Match terminal interface to customize this.'
  )
}

export const getChatContrastEntriesByKey = createLocalizedCatalog(
  () =>
    ({
      matchTerminalInterface: {
        title: translate(
          'settings.appearance.chat.matchTerminalInterface',
          'Match terminal interface'
        ),
        description: translate(
          'settings.appearance.chat.matchTerminalInterfaceDescription',
          'Keep chat fonts and colors in sync with your terminal.'
        ),
        targetSectionId: 'chat-match-terminal-interface'
      },
      contrast: {
        title: translate('settings.appearance.chat.contrast', 'Contrast'),
        description: translate(
          'settings.appearance.chat.contrastDescription',
          'Adjust text brightness against the chat background.'
        ),
        targetSectionId: 'chat-contrast'
      }
    }) satisfies Record<string, SettingsSearchEntry>
)

export function getChatContrastSearchEntries(): SettingsSearchEntry[] {
  return Object.values(getChatContrastEntriesByKey())
}

const getChatAppearanceCatalog = createLocalizedCatalog(
  () =>
    ({
      fontFamily: {
        targetSectionId: 'chat-font-family',
        title: translate('settings.appearance.chat.fontFamily', 'Font family'),
        description: translate(
          'settings.appearance.chat.fontFamilyDescription',
          'Font used for messages, activity, and the message box.'
        ),
        keywords: searchKeywords([
          ['settings.appearance.chat.title', 'Chat UI'],
          ['settings.appearance.chat.fontFamily', 'Font family'],
          ['settings.appearance.chat.fontKeywordTypeface', 'typeface'],
          ['settings.appearance.chat.fontKeywordTypography', 'typography']
        ])
      },
      textSize: {
        targetSectionId: 'chat-text-size',
        title: translate('settings.appearance.chat.textSize', 'Text size'),
        keywords: searchKeywords([
          ['settings.appearance.chat.title', 'Chat UI'],
          ['auto.components.settings.terminal.search.8afdce471f', 'Font size'],
          ['auto.components.settings.developer.permissions.search.08f8039ca9', 'accessibility'],
          ['auto.components.settings.appearance.search.3ae5de6101', 'zoom']
        ])
      },
      codeTextSize: {
        targetSectionId: 'chat-code-text-size',
        title: translate('settings.appearance.chat.codeTextSize', 'Code text size'),
        description: translate(
          'settings.appearance.chat.codeTextSizeDescription',
          'Code blocks, commands and tool output.'
        ),
        keywords: searchKeywords([
          ['settings.appearance.chat.title', 'Chat UI'],
          ['auto.components.settings.terminal.search.8afdce471f', 'Font size']
        ])
      },
      lineHeight: {
        targetSectionId: 'chat-line-height',
        title: translate('settings.appearance.chat.lineHeight', 'Line height'),
        description: translate(
          'settings.appearance.chat.lineHeightDescription',
          'Line spacing for message paragraphs and lists.'
        ),
        keywords: searchKeywords([
          translate('settings.appearance.chat.title', 'Chat UI'),
          ['settings.appearance.chat.lineHeightKeywordLineHeight', 'line height'],
          ['settings.appearance.chat.lineHeightKeywordLineSpacing', 'line spacing'],
          ['settings.appearance.chat.lineHeightKeywordLeading', 'leading']
        ])
      },
      width: {
        targetSectionId: 'chat-width',
        title: translate('settings.appearance.chat.width', 'Width'),
        description: translate(
          'settings.appearance.chat.widthDescription',
          'Limit the width of messages and the message box.'
        ),
        keywords: [
          translate('settings.appearance.chat.title', 'Chat UI'),
          ...getChatWidthOptions().map((option) => option.label)
        ]
      },
      railStyle: {
        targetSectionId: 'chat-rail-style',
        title: translate('settings.appearance.chat.railStyle', 'Message rail'),
        description: translate(
          'settings.appearance.chat.railStyleDescription',
          'The marks at the right edge, one for each message you sent. Index shows only a counter and opens the whole list.'
        ),
        keywords: [
          translate('settings.appearance.chat.title', 'Chat UI'),
          translate('settings.appearance.chat.railKeywordTimeline', 'timeline'),
          ...getChatRailStyleOptions().map((option) => option.label)
        ]
      },
      railMotion: {
        targetSectionId: 'chat-rail-motion',
        title: translate('settings.appearance.chat.railMotion', 'Go to a message'),
        description: translate(
          'settings.appearance.chat.railMotionDescription',
          'How a message you pick in the rail comes into view.'
        ),
        keywords: [
          translate('settings.appearance.chat.title', 'Chat UI'),
          translate('settings.appearance.chat.railKeywordTimeline', 'timeline'),
          ...getChatRailMotionOptions().map((option) => option.label)
        ]
      },
      reset: {
        targetSectionId: 'chat-reset',
        title: translate('settings.appearance.chat.resetAppearance', 'Reset chat appearance'),
        description: translate(
          'settings.appearance.chat.resetDescription',
          'Restore the defaults above.'
        ),
        keywords: searchKeywords([['settings.appearance.chat.resetKeyword', 'reset']])
      }
    }) satisfies Record<string, SettingsSearchEntry>
)

export function getChatAppearanceEntriesByKey(
  shortcuts?: { increase: string; decrease: string },
  t: Translate = translate
) {
  const entries = getChatAppearanceCatalog()
  return {
    ...entries,
    textSize: {
      ...entries.textSize,
      description: t(
        'settings.appearance.chat.textSizeDescription',
        'Applies to messages, activity and input. Adjust in chat with {{increase}} or {{decrease}}.',
        {
          increase: shortcuts?.increase ?? formatPrimaryShortcutLabel('zoom.in'),
          decrease: shortcuts?.decrease ?? formatPrimaryShortcutLabel('zoom.out')
        }
      )
    }
  }
}

export function getChatAppearanceSearchEntries(t: Translate = translate): SettingsSearchEntry[] {
  return [
    { title: t('auto.components.settings.Settings.2b4474780a', 'Appearance') },
    ...Object.values(getChatAppearanceEntriesByKey(undefined, t)),
    ...getChatContrastSearchEntries()
  ]
}

export function getChatRailStyleOptions(t: Translate = translate) {
  return [
    { value: 'ticks', label: t('settings.appearance.chat.railTicks', 'Ticks') },
    { value: 'dots', label: t('settings.appearance.chat.railDots', 'Dots') },
    { value: 'index', label: t('settings.appearance.chat.railIndex', 'Index') }
  ] as const
}

export function getChatRailMotionOptions(t: Translate = translate) {
  return [
    { value: 'jump', label: t('settings.appearance.chat.railJump', 'Jump') },
    { value: 'scroll', label: t('settings.appearance.chat.railScroll', 'Scroll') }
  ] as const
}

export function getChatWidthOptions(t: Translate = translate) {
  return [
    {
      value: 'comfortable',
      label: t('settings.appearance.chat.comfortable', 'Comfortable')
    },
    { value: 'wide', label: t('settings.appearance.chat.wide', 'Wide') },
    { value: 'full', label: t('settings.appearance.chat.full', 'Full') }
  ] as const
}
