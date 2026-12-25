import { createContext, useContext } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { settingScope } from '../../../../../shared/settings/host-owned-settings'

const PickedSettingsHostContext = createContext<string | null>(null)

/** Names the other host Settings is showing; null while it shows this computer. */
export const PickedSettingsHostProvider = PickedSettingsHostContext.Provider

/** The other host's name from the page, so a pane needs no store subscription of its own to say it. */
export function usePickedSettingsHostName(): string | null {
  return useContext(PickedSettingsHostContext)
}

/** Marks a setting saved on this computer while Settings shows another host. */
export function SettingScopeLabel({
  setting
}: {
  setting: keyof GlobalSettings | undefined
}): React.JSX.Element | null {
  return setting && settingScope(setting) === 'this-computer' ? <ThisComputerScopeLabel /> : null
}

/** The same mark for a row that belongs to this computer without being a saved setting. */
export function ThisComputerScopeLabel(): React.JSX.Element | null {
  const t = useTranslate()
  if (usePickedSettingsHostName() === null) {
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
