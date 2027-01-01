import { DropdownMenuCheckboxItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getTerminalProcessAwakeMenuDescription,
  getTerminalProcessAwakeMenuLabel
} from '../settings/agents/behavior/terminal-process-awake-copy'

/** The coffee menu's toggle for keeping the computer awake while local terminal processes run. */
export function TerminalProcessAwakeMenuItem(): React.JSX.Element {
  const t = useTranslate()
  const enabled = useAppStoreKey(
    'settings',
    (settings) => settings?.keepComputerAwakeWhileTerminalProcessesRun === true
  )
  return (
    <DropdownMenuCheckboxItem
      checked={enabled}
      onCheckedChange={(checked) => {
        void appStoreActions.updateSettings({
          keepComputerAwakeWhileTerminalProcessesRun: checked === true
        })
      }}
    >
      <span className="flex flex-col">
        <span>{getTerminalProcessAwakeMenuLabel(t)}</span>
        <span className="text-[11px] font-normal text-muted-foreground">
          {getTerminalProcessAwakeMenuDescription(t)}
        </span>
      </span>
    </DropdownMenuCheckboxItem>
  )
}
