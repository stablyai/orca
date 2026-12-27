import { Blocks } from 'lucide-react'
import { DropdownMenuItem, DropdownMenuShortcut } from '@/components/ui/dropdown-menu'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { togglePluginsSettings } from '@/components/settings/navigation/open-plugins-settings'
import { useTranslate } from '@/i18n/use-translate'
import { useShortcutKeyComboDetails } from '@/lib/keyboard/useShortcutLabel'

export function StatusBarPluginsMenuItem(): React.JSX.Element {
  const t = useTranslate()
  const shortcut = useShortcutKeyComboDetails('view.plugins')
  return (
    <DropdownMenuItem onSelect={togglePluginsSettings}>
      <Blocks className="size-3.5" />
      {t('auto.components.settings.PluginsSettingsSection.title', 'Plugins')}
      {shortcut.length > 0 ? (
        <DropdownMenuShortcut>
          <span className="inline-flex items-center gap-1">
            {shortcut.map((combo) => (
              <ShortcutKeyCombo
                key={`${combo.doubleTap}:${combo.keys.join('+')}`}
                keys={combo.keys}
                chords={combo.chords}
                doubleTap={combo.doubleTap}
              />
            ))}
          </span>
        </DropdownMenuShortcut>
      ) : null}
    </DropdownMenuItem>
  )
}
