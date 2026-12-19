import { isFloatingWorkspaceInSettings } from '../../../../../shared/settings/floating-workspace-cohort'
import { isPluginReplacedActionDisclosed } from '@/lib/plugins/commands/plugin-command-floating-workspace'
import { Replace } from 'lucide-react'
import {
  getKeybindingDefinition,
  isKeybindingActionId
} from '../../../../../shared/keybindings/definitions'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Switch } from '../../ui/switch'
import { DetailRow } from './PluginDetailSections'
import { appStoreActions } from '@/store/actions'

/** Orca's own name for a built-in action. */
export function builtInActionTitle(actionId: string): string {
  return (isKeybindingActionId(actionId) && getKeybindingDefinition(actionId)?.title) || actionId
}

/** A command that runs in place of a built-in action, with the switch that keeps Orca's own. */
export function PluginCommandReplacementRow({
  command
}: {
  command: { title: string; replaces: string; replacedBy?: string }
}): React.JSX.Element | null {
  const t = useTranslate()
  const floatingWorkspaceInSettings = useAppStoreKey('settings', (settings) =>
    isFloatingWorkspaceInSettings(settings)
  )
  const turnedOff = useAppStoreKey('settings', (settings) => settings?.pluginReplacementsOff)
  const updateSettings = appStoreActions.updateSettings
  const action = builtInActionTitle(command.replaces)
  const on = !(turnedOff ?? []).includes(command.replaces)
  const setOn = (next: boolean): void => {
    const others = (turnedOff ?? []).filter((id) => id !== command.replaces)
    void updateSettings({ pluginReplacementsOff: next ? others : [...others, command.replaces] })
  }
  // New profiles never see Floating Workspace, so a replacement of its action is not disclosed.
  if (!isPluginReplacedActionDisclosed(command.replaces, floatingWorkspaceInSettings)) {
    return null
  }
  return (
    <DetailRow
      icon={<Replace />}
      title={t(
        'auto.components.plugins.PluginCommandReplacementRow.title',
        '{{value0}} runs instead of Quibo’s {{value1}}',
        { value0: command.title, value1: action }
      )}
      wrap
      detailTone={command.replacedBy ? 'warning' : 'default'}
      detail={
        command.replacedBy
          ? t(
              'auto.components.plugins.PluginCommandReplacementRow.conflict',
              'Not used: {{value0}}, installed first, replaces it',
              { value0: command.replacedBy }
            )
          : t(
              'auto.components.plugins.PluginCommandReplacementRow.detail',
              'From its shortcut, the palette and menus. If the plugin fails, Quibo’s own runs.'
            )
      }
      trailing={
        command.replacedBy ? null : (
          <Switch
            checked={on}
            onCheckedChange={setOn}
            aria-label={t(
              'auto.components.plugins.PluginCommandReplacementRow.switch',
              'Use {{value0}} instead of Quibo’s {{value1}}',
              { value0: command.title, value1: action }
            )}
          />
        )
      }
    />
  )
}
