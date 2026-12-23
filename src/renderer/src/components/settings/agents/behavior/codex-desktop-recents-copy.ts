import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export function getCodexDesktopRecentsTitle(t: Translate = translate): string {
  return t(
    'settings.agents.codexDesktopRecents.title',
    'Hide all new Orca Codex chats from Desktop Recents'
  )
}

export function getCodexDesktopRecentsDescription(t: Translate = translate): string {
  return t(
    'settings.agents.codexDesktopRecents.description',
    'Also hide user-started Codex chats while keeping them resumable in Orca. Existing chats, forks and CLI sessions keep their normal visibility.'
  )
}

export function getCodexDesktopRecentsSearchEntry() {
  return {
    title: getCodexDesktopRecentsTitle(),
    description: getCodexDesktopRecentsDescription(),
    keywords: [getCodexDesktopRecentsTitle()]
  }
}
