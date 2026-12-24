import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { SettingsSearchEntry } from '../search/settings-search'

export const getChatCodeWrapSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  targetSectionId: 'chat-code-wrap',
  title: translate('components.settings.nativeChat.codeWrapTitle', 'Wrap lines in code blocks'),
  description: translate(
    'components.settings.nativeChat.codeWrapCopy',
    'Wrap long lines in chat code blocks by default.'
  )
}))
