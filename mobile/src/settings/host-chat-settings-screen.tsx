import { useEffect, useMemo, useRef, useState } from 'react'
import { BottomDrawerModalHost } from '../components/bottom-drawer/bottom-drawer-modal-host'
import { ListRow } from '../components/list/ListGroup'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import { PickerModal, type PickerOption } from '../components/sheets/PickerModal'
import { loadHosts, peekHosts } from '../host-catalog/host-store'
import type { HostProfile } from '../host-catalog/host-profile'
import type { Translate } from '../i18n/mobile-i18n'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { isRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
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
import { useHostAgentLaunchEditor, type HostSettingsReload } from './host-agent-launch-editor'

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
    void loadHosts()
      .then((hosts) => setHost(hosts.find((candidate) => candidate.id === hostId)))
      // The title falls back to "this computer"; the settings don't depend on the name.
      .catch(() => {})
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
  const [readAttempt, setReadAttempt] = useState(0)
  const [readFailed, setReadFailed] = useState(false)
  const [reload, setReload] = useState<HostSettingsReload>('pending')
  // An unconfirmed notice names whose settings reload it waits on.
  const [writeNotice, setWriteNotice] = useState<
    'failed' | 'unconfirmed' | 'launchUnconfirmed' | null
  >(null)
  const [pendingWrites, setPendingWrites] = useState(0)
  const writeQueue = useRef<Promise<void>>(Promise.resolve())
  const writesLanded = useRef(0)
  // The write in flight: a read landing meanwhile keeps its value and records the host's.
  const inFlight = useRef<{ key: HostChatSettingKey; value: unknown; hostValue: unknown } | null>(
    null
  )
  // Writes snapshot this, not render state, so a queued write sees the settled result of the one before.
  const settingsRef = useRef<HostChatSettings | null>(null)
  const showSettings = (next: HostChatSettings) => {
    settingsRef.current = next
    setSettings(next)
  }
  const [idlePickerOpen, setIdlePickerOpen] = useState(false)

  useEffect(() => {
    if (!client) {
      setIdlePickerOpen(false)
      return
    }
    let cancelled = false
    const writesAtStart = writesLanded.current
    setReadFailed(false)
    setReload('pending')
    void hostChatSettingsRead
      .request(client)
      .then((reply) => {
        const verdict = hostChatSettingsRead.interpret(reply)
        if (cancelled) {
          return
        }
        // A write replied with newer settings after this read started.
        if (writesAtStart !== writesLanded.current) {
          setReload('current')
        } else if (!verdict.accepted) {
          // A refused read confirms nothing, so keep what's shown and offer Retry when nothing is.
          setReadFailed(settingsRef.current === null)
          setReload('stale')
        } else {
          const read: HostChatSettings = verdict.value ?? {}
          const pending = inFlight.current
          if (pending) {
            pending.hostValue = read[pending.key]
          }
          showSettings(pending ? { ...read, [pending.key]: pending.value } : read)
          setReload('current')
        }
      })
      .catch(() => {
        if (!cancelled) {
          setReadFailed(true)
          setReload('stale')
        }
      })
    return () => {
      cancelled = true
    }
  }, [client, readAttempt])

  // One change at a time, so a rollback snapshot never holds another pending change.
  function mutate(run: () => Promise<void>): Promise<void> {
    setPendingWrites((count) => count + 1)
    writeQueue.current = writeQueue.current
      .then(() => {
        // A notice belongs to the last change that started, not to one queued before it.
        setWriteNotice(null)
        return run()
      })
      .catch(() => {})
      .finally(() => setPendingWrites((count) => count - 1))
    return writeQueue.current
  }
  const saving = pendingWrites > 0
  // An unconfirmed change may have saved, so reload and show what the host kept rather than guess.
  const noteWrite = (notice: 'failed' | 'unconfirmed' | null): void => {
    setWriteNotice(notice)
    if (notice === 'unconfirmed') {
      setReload('pending')
      setReadAttempt((attempt) => attempt + 1)
    }
  }

  function write<K extends HostChatSettingKey>(key: K, value: HostChatSettings[K]): Promise<void> {
    if (!client || !settings) {
      return Promise.resolve()
    }
    return mutate(async () => {
      const previous = settingsRef.current
      if (!previous) {
        return
      }
      const pending: NonNullable<typeof inFlight.current> = {
        key,
        value,
        hostValue: previous[key]
      }
      inFlight.current = pending
      showSettings({ ...previous, [key]: value })
      try {
        const reply = await hostChatSettingWrite.request(client, { [key]: value })
        const verdict = hostChatSettingWrite.interpret(reply)
        if (!verdict.accepted || !verdict.value) {
          throw new Error('refused')
        }
        // Only writes that reply with full settings make an earlier read stale.
        writesLanded.current += 1
        showSettings(verdict.value)
      } catch (error) {
        if (isRpcDeliveryUnknown(error)) {
          noteWrite('unconfirmed')
          return
        }
        // Revert only this key, to what the host last reported for it.
        showSettings({ ...(settingsRef.current ?? previous), [key]: pending.hostValue })
        setWriteNotice('failed')
      } finally {
        inFlight.current = null
      }
    })
  }

  const hostName = host?.name ?? t('settings.hostChatSettings.thisComputer', 'this computer')
  const behavior = useHostAgentBehaviorEditor({ settings, write, saving, hostName })
  const launch = useHostAgentLaunchEditor({
    client,
    hostCapabilities,
    hostName: host?.name,
    enqueue: mutate,
    onFailed: () => setWriteNotice('failed'),
    onUnconfirmed: () => setWriteNotice('launchUnconfirmed')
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
  const noticeReload = writeNotice === 'unconfirmed' ? reload : launch.reload
  const queueTitle = t('settings.hostChatSettings.queueFollowUpsTitle', 'Queue follow-ups')

  return (
    <SettingsScreen
      title={title}
      onBack={onBack}
      overlays={
        <BottomDrawerModalHost>
          {launch.overlays}
          {behavior.overlays}
          <PickerModal<string>
            visible={idlePickerOpen && client !== null && idleStop !== undefined}
            title={t('settings.hostChatSettings.idleStopTitle', 'Stop idle agents after')}
            subtitle={host?.name}
            options={idleStopOptions(idleStop, t)}
            selected={idleStop === undefined ? '' : String(idleStop)}
            onSelect={(value) => void write('nativeChatIdleStopMinutes', Number(value))}
            onClose={() => setIdlePickerOpen(false)}
          />
        </BottomDrawerModalHost>
      }
    >
      {client && settings === null && readFailed ? (
        <SettingsSection first>
          <SettingsEmptyRow>
            {t(
              'settings.hostChatSettings.loadFailed',
              'Couldn’t load this computer’s chat settings.'
            )}
          </SettingsEmptyRow>
          <ListRow
            title={t('common.retry', 'Retry')}
            accent
            onPress={() => setReadAttempt((attempt) => attempt + 1)}
            testID="host-chat-settings-retry"
          />
        </SettingsSection>
      ) : !client || settings === null ? (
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
                      disabled={saving}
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
                    disabled={saving}
                    onValueChange={(next) =>
                      void mutate(async () => noteWrite(await queueFollowUps.write(next)))
                    }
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
                disabled={saving}
                onPress={() => setIdlePickerOpen(true)}
                testID="host-chat-idle-stop"
              />
            </SettingsSection>
          ) : null}
          {launch.sections}
          {behavior.sections}
          {writeNotice === 'failed' ? (
            <SettingsNote error>
              {t(
                'settings.hostChatSettings.writeFailed',
                'This computer didn’t save the change. Try again.'
              )}
            </SettingsNote>
          ) : writeNotice !== null ? (
            <SettingsNote error>
              {noticeReload === 'pending'
                ? t(
                    'settings.hostChatSettings.writeUnconfirmedReloading',
                    'This computer didn’t confirm the change. Reloading its settings…'
                  )
                : noticeReload === 'stale'
                  ? t(
                      'settings.hostChatSettings.writeUnconfirmedStale',
                      'This computer didn’t confirm the change, and its settings couldn’t be reloaded. Reopen this screen to check.'
                    )
                  : t(
                      'settings.hostChatSettings.writeUnconfirmed',
                      'This computer didn’t confirm the change. Showing the settings it reports now.'
                    )}
            </SettingsNote>
          ) : null}
        </>
      )}
    </SettingsScreen>
  )
}
