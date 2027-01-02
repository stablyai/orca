import { useChatPermissionSettings } from './use-chat-permission-settings'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  AGENT_CHAT_PERMISSION_MODES,
  newChatPermissionModeForSettings
} from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { agentChatPermissionModes } from '#shared/agent-launch/permissions/agent-chat-permission-support'
import { TUI_AGENT_DISPLAY_NAMES } from '#shared/agent-launch/catalog/tui-agent-display-names'
import { PERMISSION_CHOICE_AGENTS } from '#shared/agent-launch/permissions/tui-agent-permission-choice'
import { Button } from '../../ui/button'
import { NativeChatPermissionModePicker } from '../../native-chat/session/options/controls/NativeChatPermissionModePicker'
import { nativeChatPermissionModeLabel } from '@/lib/agent-session/options/native-chat-permission-mode-labels'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SettingsGroupScrollRows } from '../section-layout/SettingsGroup'
import { getChatPermissionSearchEntry } from './chat-permission-search'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { hostUpdateSentence } from '../host-scope/HostSentence'
import { useSettingsHostLabel } from '../host-scope/use-host-setting'

/** The host seeds every chat from its agent's one stored permission. Mounted only while its row shows: it reads that host. */
export function ChatPermissionSetting({
  settings,
  hostScope,
  updateSettings
}: {
  settings: GlobalSettings
  hostScope: SettingsHostScope
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const { capability, settings: permissionSettings } = useChatPermissionSettings(
    settings,
    hostScope
  )
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const picked = hostScope.rows !== undefined
  const supported = capability === 'supported'
  const modern = picked || capability !== 'unsupported'
  const serverNote = !picked
    ? null
    : !hostScope.available
      ? t('components.settings.hostScope.loadFailed', 'Could not load settings for this host.')
      : capability === 'unsupported'
        ? hostUpdateSentence(hostLabel, t)
        : null
  const openSettingsTarget = appStoreActions.openSettingsTarget
  if (settings.nativeChatPermissionMode === undefined) {
    return null
  }
  const entry = getChatPermissionSearchEntry(picked || supported)
  const agents = PERMISSION_CHOICE_AGENTS.filter((agent) => agentChatPermissionModes(agent))
  return (
    <>
      <SettingsRow
        label={entry.title}
        description={serverNote ?? entry.description}
        control={
          modern ? (
            <Button
              variant="link"
              size="xs"
              disabled={!supported || serverNote !== null}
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
      {modern && serverNote === null ? (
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
    </>
  )
}
