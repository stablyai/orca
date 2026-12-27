import { translate } from '@/i18n/i18n'

const GROUP_KEYS: Record<string, string> = {
  Global: 'settings.shortcuts.groups.global',
  Tabs: 'settings.shortcuts.groups.tabs',
  'Tab Navigation': 'settings.shortcuts.groups.tabNavigation',
  'Quick Commands': 'settings.shortcuts.groups.quickCommands',
  Browser: 'settings.shortcuts.groups.browser',
  Editors: 'settings.shortcuts.groups.editors',
  'File Explorer': 'settings.shortcuts.groups.fileExplorer',
  Settings: 'settings.shortcuts.groups.settings',
  'Terminal Panes': 'settings.shortcuts.groups.terminalPanes',
  Agents: 'settings.shortcuts.groups.agents',
  Chat: 'settings.shortcuts.groups.chat',
  Bots: 'settings.shortcuts.groups.bots'
}

export function translateShortcutGroupTitle(group: string): string {
  const key = GROUP_KEYS[group]
  return key ? translate(key, group) : group
}
