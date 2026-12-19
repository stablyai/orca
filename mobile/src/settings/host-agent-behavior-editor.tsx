import { useState, type ReactNode } from 'react'
import { isNativeChatShellEnvironmentName } from '../../../src/shared/native-chat/settings/native-chat-shell-environment'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import { ListRow } from '../components/list/ListGroup'
import { PickerModal } from '../components/sheets/PickerModal'
import { TextInputModal } from '../components/sheets/TextInputModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SettingsSection } from './settings-screen-frame'
import type { HostChatSettingKey, HostChatSettings } from './host-chat-settings-model'

type Write = <K extends HostChatSettingKey>(key: K, value: HostChatSettings[K]) => Promise<void>
type Sheet = { kind: 'surface' | 'add-name' } | { kind: 'name-actions'; name: string } | null

/** Where this computer opens agents it starts, its Codex history sharing and its chats' shell environment. */
export function useHostAgentBehaviorEditor({
  settings,
  write,
  saving,
  hostName
}: {
  settings: HostChatSettings | null
  write: Write
  /** List edits build on the shown names, so they wait until queued writes settle. */
  saving: boolean
  hostName: string
}): { shown: boolean; sections: ReactNode; overlays: ReactNode } {
  const t = useMobileTranslation()
  const [sheet, setSheet] = useState<Sheet>(null)
  const surface = settings?.agentDefaultSurface
  const codex = settings?.codexShareHistoryAcrossAccounts
  const inherit = settings?.nativeChatInheritShellEnvironment
  const names = settings?.nativeChatShellEnvironmentVariables
  const shown =
    surface !== undefined || codex !== undefined || inherit !== undefined || names !== undefined
  if (!shown) {
    return { shown, sections: null, overlays: null }
  }
  const surfaceTitle = t('settings.hostAgentBehavior.surfaceTitle', 'Open agents as')
  const surfaceLabel = (value: 'chat' | 'terminal') =>
    value === 'chat'
      ? t('settings.hostAgentBehavior.surfaceChat', 'Chat')
      : t('settings.hostAgentBehavior.surfaceTerminal', 'Terminal')
  const codexTitle = t(
    'settings.hostAgentBehavior.codexHistoryTitle',
    'Share Codex history across accounts'
  )
  const shellTitle = t('settings.hostAgentBehavior.shellEnvTitle', 'Use your shell environment')
  const actions = sheet?.kind === 'name-actions' ? sheet : null

  const sections = (
    <>
      {surface !== undefined ? (
        <SettingsSection
          footer={t(
            'settings.hostAgentBehavior.surfaceFooter',
            'The default for agents {{host}} starts itself, such as from its CLI or orchestration workers.',
            { host: hostName }
          )}
        >
          <ListRow
            title={surfaceTitle}
            value={surfaceLabel(surface)}
            picker
            onPress={() => setSheet({ kind: 'surface' })}
            testID="host-agent-default-surface"
          />
        </SettingsSection>
      ) : null}
      {codex !== undefined ? (
        <SettingsSection
          footer={t(
            'settings.hostAgentBehavior.codexHistoryFooter',
            "Lets each Codex account, and your own ~/.codex, resume conversations started on the others. Turn off to keep every account's history separate. Turning it off removes nothing already shared."
          )}
        >
          <ListRow
            title={codexTitle}
            accessory={
              <MobileSwitch
                accessibilityLabel={codexTitle}
                value={codex}
                onValueChange={(next) => void write('codexShareHistoryAcrossAccounts', next)}
                testID="host-agent-codex-history"
              />
            }
          />
        </SettingsSection>
      ) : null}
      {inherit !== undefined ? (
        <SettingsSection
          footer={t(
            'settings.hostAgentBehavior.shellEnvFooter',
            'Codex and Claude chats start with every variable your login shell exports, the same as a terminal. Turn off to choose which ones they get.'
          )}
        >
          <ListRow
            title={shellTitle}
            accessory={
              <MobileSwitch
                accessibilityLabel={shellTitle}
                value={inherit}
                onValueChange={(next) => void write('nativeChatInheritShellEnvironment', next)}
                testID="host-agent-shell-env"
              />
            }
          />
        </SettingsSection>
      ) : null}
      {inherit === false && names !== undefined ? (
        <SettingsSection
          title={t(
            'settings.hostAgentBehavior.shellEnvNamesTitle',
            'Variables to pass from your shell'
          )}
          footer={t(
            'settings.hostAgentBehavior.shellEnvNamesFooter',
            'PATH, locale, and SSH_AUTH_SOCK are always passed. Applies the next time a chat starts or resumes.'
          )}
        >
          {names.map((name) => (
            <ListRow
              key={name}
              title={name}
              navigates
              disabled={saving}
              onPress={() => setSheet({ kind: 'name-actions', name })}
            />
          ))}
          <ListRow
            title={t('settings.hostAgentBehavior.shellEnvNameAdd', 'Add variable')}
            accent
            disabled={saving}
            onPress={() => setSheet({ kind: 'add-name' })}
            testID="host-agent-shell-env-add"
          />
        </SettingsSection>
      ) : null}
    </>
  )

  const overlays = (
    <>
      <PickerModal<'chat' | 'terminal'>
        visible={sheet?.kind === 'surface' && surface !== undefined}
        title={surfaceTitle}
        subtitle={hostName}
        options={[
          { value: 'chat', label: surfaceLabel('chat') },
          { value: 'terminal', label: surfaceLabel('terminal') }
        ]}
        selected={surface ?? 'terminal'}
        onSelect={(value) => void write('agentDefaultSurface', value)}
        onClose={() => setSheet(null)}
      />
      <TextInputModal
        visible={sheet?.kind === 'add-name'}
        title={t(
          'settings.hostAgentBehavior.shellEnvNamesTitle',
          'Variables to pass from your shell'
        )}
        subtitle={hostName}
        placeholder={t('settings.hostAgentBehavior.shellEnvNamePlaceholder', 'Variable name')}
        submitLabel={t('settings.hostAgentBehavior.shellEnvNameAdd', 'Add variable')}
        onSubmit={(value) => {
          if (!isNativeChatShellEnvironmentName(value)) {
            return
          }
          setSheet(null)
          if (names && !names.includes(value)) {
            void write('nativeChatShellEnvironmentVariables', [...names, value])
          }
        }}
        onCancel={() => setSheet(null)}
      />
      <PickerModal<string>
        visible={actions !== null}
        title={actions?.name ?? ''}
        subtitle={hostName}
        options={[{ value: 'remove', label: t('settings.hostAgentBehavior.remove', 'Remove') }]}
        selected=""
        onSelect={() => {
          if (actions && names) {
            void write(
              'nativeChatShellEnvironmentVariables',
              names.filter((entry) => entry !== actions.name)
            )
          }
        }}
        onClose={() => setSheet(null)}
      />
    </>
  )
  return { shown, sections, overlays }
}
