import { DropdownMenuCheckboxItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getKeepScreenOnTitle } from '../settings/agents/behavior/keep-screen-on-copy'
import { useComputerNeedsScreenOn } from '../settings/agents/behavior/use-computer-needs-screen-on'

/** The coffee menu's copy of Keep the screen on; it has no effect while keep-awake is off. */
export function KeepScreenOnMenuItem({ awakeOff }: { awakeOff: boolean }): React.JSX.Element {
  const t = useTranslate()
  const keepScreenOn = useAppStoreKey('settings', (settings) => settings?.keepScreenOn === true)
  const needsScreenOn = useComputerNeedsScreenOn()
  return (
    <DropdownMenuCheckboxItem
      checked={!awakeOff && (needsScreenOn || keepScreenOn)}
      disabled={awakeOff || needsScreenOn}
      onCheckedChange={(checked) => {
        void appStoreActions.updateSettings({ keepScreenOn: checked === true })
      }}
    >
      <span className="flex flex-col">
        <span>{getKeepScreenOnTitle(t)}</span>
        <span className="text-[11px] font-normal text-muted-foreground">
          {needsScreenOn
            ? t('settings.keepScreenOn.menuRequired', 'This computer needs it on to stay awake')
            : t('settings.keepScreenOn.menuDescription', 'Don’t let the screen turn off')}
        </span>
      </span>
    </DropdownMenuCheckboxItem>
  )
}
