import { createContext, useContext } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { SettingScope } from '../../../../../shared/settings/host-owned-settings'
import type { SettingsNavTarget } from '../navigation/settings-navigation-types'

/** A whole pane's scope; `per-group` panes declare it on their groups and rows, `named` panes name each row's computer. */
type SettingsSectionScope = SettingScope | 'per-group' | 'named'

const SETTINGS_SECTION_SCOPE: Readonly<Record<string, SettingsSectionScope>> = {
  general: 'per-group',
  'workspace-cleanup': 'host',
  integrations: 'named',
  accounts: 'per-group',
  browser: 'per-group',
  git: 'per-group',
  tasks: 'per-group',
  appearance: 'per-group',
  chat: 'per-group',
  input: 'this-computer',
  'floating-workspace': 'this-computer',
  terminal: 'per-group',
  'quick-commands': 'named',
  notifications: 'host',
  'computer-use': 'this-computer',
  'developer-permissions': 'this-computer',
  privacy: 'this-computer',
  advanced: 'this-computer',
  dev: 'this-computer',
  voice: 'this-computer',
  shortcuts: 'this-computer',
  stats: 'host',
  ssh: 'named',
  experimental: 'this-computer',
  plugins: 'this-computer',
  agents: 'per-group',
  'mcp-servers': 'host',
  orchestration: 'per-group',
  artifacts: 'per-group',
  'session-history': 'named',
  'share-skills': 'per-group',
  'shared-links': 'named',
  automations: 'this-computer',
  bots: 'named',
  'orca-account': 'host',
  linear: 'named',
  'setup-guide': 'per-group',
  servers: 'named',
  mobile: 'this-computer',
  'mobile-emulator': 'this-computer',
  repo: 'named'
} satisfies Record<SettingsNavTarget, SettingsSectionScope>

export function settingsSectionScope(sectionId: string): SettingsSectionScope | undefined {
  return Object.hasOwn(SETTINGS_SECTION_SCOPE, sectionId)
    ? SETTINGS_SECTION_SCOPE[sectionId]
    : undefined
}

const PickedSettingsHostContext = createContext<string | null>(null)

/** Names the other host Settings is showing; null while it shows this computer. */
export const PickedSettingsHostProvider = PickedSettingsHostContext.Provider

/** Marks a setting saved on this computer while Settings shows another host. */
export function SettingScopeLabel({
  scope
}: {
  scope: SettingsSectionScope | undefined
}): React.JSX.Element | null {
  const t = useTranslate()
  const host = useContext(PickedSettingsHostContext)
  if (scope !== 'this-computer' || host === null) {
    return null
  }
  return (
    <span
      data-setting-scope="this-computer"
      className="inline-flex shrink-0 items-center rounded-full border border-border/40 bg-muted/30 px-1.5 py-0.5 text-3xs font-medium leading-none text-muted-foreground"
    >
      {t('components.settings.hostScope.thisComputer', 'This computer')}
    </span>
  )
}
