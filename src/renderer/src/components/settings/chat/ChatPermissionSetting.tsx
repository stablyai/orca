import { useChatPermissionSettings } from './use-chat-permission-settings'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  AGENT_CHAT_PERMISSION_MODES,
  newChatPermissionModeForSettings
} from '../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { agentChatPermissionModes } from '../../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { PERMISSION_CHOICE_AGENTS } from '../../../../../shared/agent-launch/permissions/tui-agent-permission-choice'
import { Button } from '../../ui/button'
import { NativeChatPermissionModePicker } from '../../native-chat/session/options/controls/NativeChatPermissionModePicker'
import { nativeChatPermissionModeLabel } from '../../native-chat/session/options/controls/native-chat-permission-mode-labels'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroupScrollRows } from '../section-layout/SettingsGroup'
import { getChatPermissionSearchEntry } from './chat-permission-search'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import { getHostSettingUnsupportedNote, useSettingsHostLabel } from '../host-scope/use-host-setting'

/** The host seeds every chat from its agent's one stored permission. */
export function ChatPermissionSetting({
  settings,
  updateSettings,
  hostScope,
  forceVisible
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  hostScope?: SettingsHostScope
  forceVisible: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const hostLabel = useSettingsHostLabel(hostScope?.target ?? { kind: 'local' })
  const {
    capability,
    available,
    scopedToServer,
    settings: permissionSettings
  } = useChatPermissionSettings(settings, hostScope)
  const supported = available && capability === 'supported'
  // On a remote server, never fall back to the legacy local desktop picker.
  const modern = scopedToServer || capability !== 'unsupported'
  const openSettingsTarget = appStoreActions.openSettingsTarget
  if (settings.nativeChatPermissionMode === undefined) {
    return null
  }
  const entry = getChatPermissionSearchEntry(supported)
  const description =
    scopedToServer && available && capability === 'unsupported'
      ? getHostSettingUnsupportedNote(hostLabel, t)
      : entry.description
  const agents = PERMISSION_CHOICE_AGENTS.filter((agent) => agentChatPermissionModes(agent))
  return (
    <SearchableSetting
      {...entry}
      id="chat-permissions"
      forceVisible={forceVisible}
      className="max-w-none"
    >
      <SettingsRow
        label={entry.title}
        description={description}
        control={
          modern ? (
            <Button
              variant="link"
              size="xs"
              disabled={!supported}
              onClick={() => openSettingsTarget({ pane: 'agents', repoId: null })}
            >
              {t('settings.chat.permissionsAgentsLink', 'Settings → Agents')}
            </Button>
          ) : (
            <NativeChatPermissionModePicker
              current={settings.nativeChatPermissionMode}
              modes={AGENT_CHAT_PERMISSION_MODES}
              onSelect={(mode) => updateSettings({ nativeChatPermissionMode: mode })}
            />
          )
        }
      />
      {modern ? (
        // Why: one row per agent; past five they scroll under the header row.
        <SettingsGroupScrollRows
          rowCount={agents.length}
          label={t('settings.chat.permissionsAgentList', 'Permissions for new chats, by agent')}
        >
          {agents.map((agent) => {
            const mode = newChatPermissionModeForSettings(agent, permissionSettings)
            const label =
              mode === 'own'
                ? t('settings.agents.permissionOwnShort', 'Own settings')
                : mode
                  ? nativeChatPermissionModeLabel(mode, t)
                  : ''
            return (
              <SettingsRow
                key={agent}
                label={TUI_AGENT_DISPLAY_NAMES[agent]}
                control={
                  <span className="text-xs text-muted-foreground">
                    {supported && permissionSettings ? label : '—'}
                  </span>
                }
              />
            )
          })}
        </SettingsGroupScrollRows>
      ) : null}
    </SearchableSetting>
  )
}
