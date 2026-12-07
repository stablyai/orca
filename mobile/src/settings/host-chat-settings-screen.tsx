import { useEffect, useMemo, useState } from 'react'
import { ListRow } from '../components/list/ListGroup'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import { PickerModal, type PickerOption } from '../components/sheets/PickerModal'
import { loadHosts, peekHosts } from '../host-catalog/host-store'
import type { HostProfile } from '../host-catalog/host-profile'
import type { Translate } from '../i18n/mobile-i18n'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useHostStatusGates } from '../transport/connection/host-status-gates'
import {
  NATIVE_CHAT_IDLE_STOP_MINUTE_CHOICES,
  NATIVE_CHAT_IDLE_STOP_NEVER
} from '../../../src/shared/native-chat/settings/native-chat-idle-stop'
import { useFocusedSettingsHostClients } from './settings-host-client-connections'
import {
  SettingsEmptyRow,
  SettingsNote,
  SettingsScreen,
  SettingsSection
} from './settings-screen-frame'
import {
  HOST_CHAT_SWITCH_KEYS,
  type HostChatSettingKey,
  type HostChatSettings,
  type HostChatSwitchKey
} from './host-chat-settings-model'
import { hostChatSettingsRead, hostChatSettingWrite } from './host-chat-settings-operations'
import { useHostChatQueueFollowUps } from './host-chat-queue-follow-ups'
import { useHostAgentBehaviorEditor } from './host-agent-behavior-editor'
import { useHostAgentLaunchEditor } from './host-agent-launch-editor'

function idleStopLabel(minutes: number, t: Translate): string {
  if (minutes === NATIVE_CHAT_IDLE_STOP_NEVER) {
    return t('settings.hostChatSettings.idleStopNever', 'Never')
  }
  if (minutes % 60 === 0) {
    const count = minutes / 60
    return count === 1
      ? t('settings.hostChatSettings.hours_one', '{{count}} hour', { count })
      : t('settings.hostChatSettings.hours_other', '{{count}} hours', { count })
  }
  return minutes === 1
    ? t('settings.hostChatSettings.minutes_one', '{{count}} minute', { count: minutes })
    : t('settings.hostChatSettings.minutes_other', '{{count}} minutes', { count: minutes })
}

function idleStopOptions(current: number | undefined, t: Translate): PickerOption<string>[] {
  // Keep a value set on the computer selectable rather than showing no pick.
  const choices =
    current === undefined || NATIVE_CHAT_IDLE_STOP_MINUTE_CHOICES.includes(current)
      ? NATIVE_CHAT_IDLE_STOP_MINUTE_CHOICES
      : [current, ...NATIVE_CHAT_IDLE_STOP_MINUTE_CHOICES]
  return choices.map((minutes) => ({ value: String(minutes), label: idleStopLabel(minutes, t) }))
}

function switchCopy(key: HostChatSwitchKey, t: Translate): { title: string; footer: string } {
  switch (key) {
    case 'nativeChatAutoName':
      return {
        title: t('settings.hostChatSettings.autoNameTitle', 'Name chats automatically'),
        footer: t(
          'settings.hostChatSettings.autoNameFooter',
          'The chat’s agent names it from its first message.'
        )
      }
    case 'nativeChatAutoContinueAfterUsageLimit':
      return {
        title: t('settings.hostChatSettings.usageLimitTitle', 'Continue after a usage limit'),
        footer: t(
          'settings.hostChatSettings.usageLimitFooter',
          'When a usage limit resets, Orca tells the chat to continue where it left off.'
        )
      }
    case 'nativeChatIdleCompaction':
      return {
        title: t('settings.hostChatSettings.idleCompactionTitle', 'Compact idle Claude chats'),
        footer: t(
          'settings.hostChatSettings.idleCompactionFooter',
          'Compacts a large idle Claude chat before its prompt cache expires, so your next message uses less of your limit.'
        )
      }
  }
}

/** Chat settings a computer keeps for its own chats; each row shows only when that computer accepts it. */
export default function HostChatSettingsScreen({
  hostId,
  onBack
}: {
  hostId: string
  onBack: () => void
}) {
  const t = useMobileTranslation()
  const [host, setHost] = useState<HostProfile | undefined>(() =>
    peekHosts()?.find((candidate) => candidate.id === hostId)
  )
  useEffect(() => {
    void loadHosts().then((hosts) => setHost(hosts.find((candidate) => candidate.id === hostId)))
  }, [hostId])
  const hostIds = useMemo(() => [hostId], [hostId])
  const { clients } = useFocusedSettingsHostClients(hostIds)
  const entry = clients.find((candidate) => candidate.hostId === hostId)
  const client: RpcClient | null = entry?.state === 'connected' ? entry.client : null
  // This computer answers the write, so its own capabilities decide whether it accepts the value.
  const { hostCapabilities } = useHostStatusGates({
    hostId,
    client,
    connState: entry?.state ?? 'disconnected'
  })
  const queueFollowUps = useHostChatQueueFollowUps(client, hostCapabilities)

  const [settings, setSettings] = useState<HostChatSettings | null>(null)
  const [failed, setFailed] = useState(false)
  const [idlePickerOpen, setIdlePickerOpen] = useState(false)

  useEffect(() => {
    if (!client) {
      return
    }
    let cancelled = false
    void hostChatSettingsRead
      .request(client)
      .then((reply) => {
        const verdict = hostChatSettingsRead.interpret(reply)
        if (!cancelled) {
          setSettings(verdict.accepted ? (verdict.value ?? {}) : {})
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSettings((current) => current ?? {})
        }
      })
    return () => {
      cancelled = true
    }
  }, [client])

  async function write<K extends HostChatSettingKey>(key: K, value: HostChatSettings[K]) {
    if (!client || !settings) {
      return
    }
    const previous = settings
    setFailed(false)
    setSettings({ ...settings, [key]: value })
    try {
      const reply = await hostChatSettingWrite.request(client, { [key]: value })
      const verdict = hostChatSettingWrite.interpret(reply)
      if (!verdict.accepted || !verdict.value) {
        throw new Error('refused')
      }
      setSettings(verdict.value)
    } catch {
      setSettings(previous)
      setFailed(true)
    }
  }

  const hostName = host?.name ?? t('settings.hostChatSettings.thisComputer', 'this computer')
  const behavior = useHostAgentBehaviorEditor({ settings, write, hostName })
  const launch = useHostAgentLaunchEditor({
    client,
    hostCapabilities,
    hostName: host?.name,
    onFailed: setFailed
  })
  const title = t('settings.hostChatSettings.title', 'Chats on {{name}}', { name: hostName })
  const idleStop = settings?.nativeChatIdleStopMinutes
  const switches = HOST_CHAT_SWITCH_KEYS.filter((key) => settings?.[key] !== undefined)
  const empty =
    settings !== null &&
    switches.length === 0 &&
    idleStop === undefined &&
    queueFollowUps.value === null &&
    !behavior.shown &&
    launch.loaded &&
    !launch.available
  const queueTitle = t('settings.hostChatSettings.queueFollowUpsTitle', 'Queue follow-ups')

  return (
    <SettingsScreen
      title={title}
      onBack={onBack}
      overlays={
        <>
          {launch.overlays}
          {behavior.overlays}
          <PickerModal<string>
            visible={idlePickerOpen && idleStop !== undefined}
            title={t('settings.hostChatSettings.idleStopTitle', 'Stop idle agents after')}
            subtitle={host?.name}
            options={idleStopOptions(idleStop, t)}
            selected={idleStop === undefined ? '' : String(idleStop)}
            onSelect={(value) => void write('nativeChatIdleStopMinutes', Number(value))}
            onClose={() => setIdlePickerOpen(false)}
          />
        </>
      }
    >
      {!client || settings === null ? (
        <SettingsSection first>
          <SettingsEmptyRow>
            {client
              ? t('settings.hostChatSettings.loading', 'Loading…')
              : t(
                  'settings.hostChatSettings.offline',
                  'Connect to this computer to change its chat settings.'
                )}
          </SettingsEmptyRow>
        </SettingsSection>
      ) : empty ? (
        <SettingsSection first>
          <SettingsEmptyRow>
            {t(
              'settings.hostChatSettings.unsupported',
              'Update Orca on this computer to change its chat settings here.'
            )}
          </SettingsEmptyRow>
        </SettingsSection>
      ) : (
        <>
          {switches.map((key, index) => {
            const copy = switchCopy(key, t)
            return (
              <SettingsSection key={key} first={index === 0} footer={copy.footer}>
                <ListRow
                  title={copy.title}
                  accessory={
                    <MobileSwitch
                      accessibilityLabel={copy.title}
                      value={settings[key] === true}
                      onValueChange={(next) => void write(key, next)}
                      testID={`host-chat-${key}`}
                    />
                  }
                />
              </SettingsSection>
            )
          })}
          {queueFollowUps.value !== null ? (
            <SettingsSection
              first={switches.length === 0}
              footer={t(
                'settings.hostChatSettings.queueFollowUpsFooter',
                'Messages sent while the agent works wait as cards until the turn ends, instead of going into the running turn.'
              )}
            >
              <ListRow
                title={queueTitle}
                accessory={
                  <MobileSwitch
                    accessibilityLabel={queueTitle}
                    value={queueFollowUps.value}
                    onValueChange={(next) => {
                      setFailed(false)
                      void queueFollowUps.write(next).then((saved) => setFailed(!saved))
                    }}
                    testID="host-chat-nativeChatQueueFollowUps"
                  />
                }
              />
            </SettingsSection>
          ) : null}
          {idleStop !== undefined ? (
            <SettingsSection
              first={switches.length === 0 && queueFollowUps.value === null}
              footer={t(
                'settings.hostChatSettings.idleStopFooter',
                'Ends a chat’s agent after it sits idle this long, to free memory. The chat stays; your next message starts the agent again.'
              )}
            >
              <ListRow
                title={t('settings.hostChatSettings.idleStopTitle', 'Stop idle agents after')}
                value={idleStopLabel(idleStop, t)}
                picker
                onPress={() => setIdlePickerOpen(true)}
                testID="host-chat-idle-stop"
              />
            </SettingsSection>
          ) : null}
          {launch.sections}
          {behavior.sections}
          {failed ? (
            <SettingsNote error>
              {t(
                'settings.hostChatSettings.writeFailed',
                'This computer didn’t save the change. Try again.'
              )}
            </SettingsNote>
          ) : null}
        </>
      )}
    </SettingsScreen>
  )
}
