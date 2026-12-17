import { useEffect, useMemo, useRef, useState } from 'react'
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

  // Bound to the client that read it, so a replacement client's failed first read can't leave it editable.
  const [shown, setShown] = useState<{ client: RpcClient; settings: HostChatSettings } | null>(null)
  const settings = shown && shown.client === client ? shown.settings : null
  const [readAttempt, setReadAttempt] = useState(0)
  const [readFailed, setReadFailed] = useState(false)
  const [writeNotice, setWriteNotice] = useState<'failed' | 'unconfirmed' | 'unreadable' | null>(
    null
  )
  const [pendingWrites, setPendingWrites] = useState(0)
  // A lost write reply left a guess on screen that no read of this computer has replaced yet.
  const [unverified, setUnverified] = useState(false)
  const writeQueue = useRef<Promise<void>>(Promise.resolve())
  const writesStarted = useRef(0)
  // Writes snapshot this, not render state, so a queued write sees the settled result of the one before.
  const settingsRef = useRef<HostChatSettings | null>(null)
  // Bumped on disconnect: a reconnect may hand back the same client, which must read again first.
  const acquisition = useRef(0)
  const showSettings = (owner: RpcClient, next: HostChatSettings, epoch: number) => {
    if (epoch === acquisition.current) {
      settingsRef.current = next
      setShown({ client: owner, settings: next })
    }
  }
  const [idlePickerOpen, setIdlePickerOpen] = useState(false)

  useEffect(() => {
    if (!client) {
      acquisition.current += 1
      settingsRef.current = null
      setShown(null)
      setIdlePickerOpen(false)
      return
    }
    let cancelled = false
    const epoch = acquisition.current
    const writesAtStart = writesStarted.current
    const generation = client.getGeneration?.()
    setReadFailed(false)
    void hostChatSettingsRead
      .request(client)
      .then((reply) => {
        const verdict = hostChatSettingsRead.interpret(reply)
        // A snapshot from before a transport migration may be stale, so read again.
        if (!cancelled && client.getGeneration?.() !== generation) {
          setReadAttempt((attempt) => attempt + 1)
          return
        }
        // A write that started after this read already replied with newer settings.
        if (!cancelled && writesAtStart === writesStarted.current) {
          showSettings(client, verdict.accepted ? (verdict.value ?? {}) : {}, epoch)
          setUnverified(false)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setReadFailed(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [client, readAttempt])

  useEffect(() => {
    if (!client) {
      return
    }
    // A transport migration with nothing in flight leaves the shown snapshot unverified: lock and reread.
    const generation = client.getGeneration?.()
    return client.onStateChange((state) => {
      if (state === 'connected' && client.getGeneration?.() !== generation) {
        setUnverified(true)
        setIdlePickerOpen(false)
        setReadAttempt((attempt) => attempt + 1)
      }
    })
  }, [client, readAttempt])

  // One change at a time, so a rollback snapshot never holds another pending change.
  function mutate(run: () => Promise<void>): Promise<void> {
    setPendingWrites((count) => count + 1)
    setWriteNotice(null)
    writeQueue.current = writeQueue.current
      .then(run)
      .catch(() => {})
      .finally(() => setPendingWrites((count) => count - 1))
    return writeQueue.current
  }
  const saving = pendingWrites > 0
  // Either guess left on screen locks every control until the computer reports that value again.
  const locked = saving || unverified || queueFollowUps.unverified
  useEffect(() => {
    // Once both values are reread, only the unconfirmed write is still worth flagging.
    if (!unverified && !queueFollowUps.unverified) {
      setWriteNotice((notice) => (notice === 'unreadable' ? 'unconfirmed' : notice))
    }
  }, [unverified, queueFollowUps.unverified])

  function write<K extends HostChatSettingKey>(key: K, value: HostChatSettings[K]): Promise<void> {
    if (!client || !settings) {
      return Promise.resolve()
    }
    return mutate(async () => {
      const previous = settingsRef.current
      if (!previous) {
        return
      }
      // Only writes that reply with full settings make an earlier read stale.
      writesStarted.current += 1
      const epoch = acquisition.current
      showSettings(client, { ...previous, [key]: value }, epoch)
      const writeGeneration = client.getGeneration?.()
      try {
        const reply = await hostChatSettingWrite.request(client, { [key]: value })
        const verdict = hostChatSettingWrite.interpret(reply)
        if (!verdict.accepted || !verdict.value) {
          throw new Error('refused')
        }
        // A reply from before a transport migration is saved but may be stale: reread below.
        if (client.getGeneration?.() === writeGeneration) {
          showSettings(client, verdict.value, epoch)
          return
        }
      } catch (error) {
        if (!isRpcDeliveryUnknown(error)) {
          // Revert only this key; a read may have landed since the snapshot.
          showSettings(
            client,
            { ...(settingsRef.current ?? previous), [key]: previous[key] },
            epoch
          )
          setWriteNotice('failed')
          return
        }
      }
      // The host may have saved it: keep the lock until it reports what it kept.
      setUnverified(true)
      const rereadGeneration = client.getGeneration?.()
      const reread = await hostChatSettingsRead.request(client).then(
        (reply) => hostChatSettingsRead.interpret(reply),
        () => null
      )
      // A refused or pre-migration reread reports nothing current, so the guess and its lock stay.
      const current = reread?.accepted && client.getGeneration?.() === rereadGeneration
      if (current) {
        showSettings(client, reread.value ?? {}, epoch)
        setUnverified(false)
      } else if (client.getGeneration?.() !== rereadGeneration) {
        setReadAttempt((attempt) => attempt + 1)
      }
      setWriteNotice(current ? 'unconfirmed' : 'unreadable')
    })
  }

  const title = t('settings.hostChatSettings.title', 'Chats on {{name}}', {
    name: host?.name ?? t('settings.hostChatSettings.thisComputer', 'this computer')
  })
  const idleStop = settings?.nativeChatIdleStopMinutes
  const switches = HOST_CHAT_SWITCH_KEYS.filter((key) => settings?.[key] !== undefined)
  const empty =
    settings !== null &&
    switches.length === 0 &&
    idleStop === undefined &&
    queueFollowUps.value === null
  const queueTitle = t('settings.hostChatSettings.queueFollowUpsTitle', 'Queue follow-ups')

  return (
    <SettingsScreen
      title={title}
      onBack={onBack}
      overlays={
        <PickerModal<string>
          visible={idlePickerOpen && !locked && client !== null && idleStop !== undefined}
          title={t('settings.hostChatSettings.idleStopTitle', 'Stop idle agents after')}
          subtitle={host?.name}
          options={idleStopOptions(idleStop, t)}
          selected={idleStop === undefined ? '' : String(idleStop)}
          onSelect={(value) => {
            if (!locked) {
              void write('nativeChatIdleStopMinutes', Number(value))
            }
          }}
          onClose={() => setIdlePickerOpen(false)}
        />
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
                      disabled={locked}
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
                    disabled={locked}
                    onValueChange={(next) =>
                      void mutate(async () => {
                        const outcome = await queueFollowUps.write(next)
                        if (outcome !== 'saved') {
                          setWriteNotice(outcome)
                        }
                      })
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
                disabled={locked}
                onPress={() => setIdlePickerOpen(true)}
                testID="host-chat-idle-stop"
              />
            </SettingsSection>
          ) : null}
          {writeNotice === 'failed' ? (
            <SettingsNote error>
              {t(
                'settings.hostChatSettings.writeFailed',
                'This computer didn’t save the change. Try again.'
              )}
            </SettingsNote>
          ) : writeNotice === 'unconfirmed' ||
            writeNotice === 'unreadable' ||
            ((unverified || queueFollowUps.unverified) && !saving) ? (
            <SettingsNote error>
              {readFailed || writeNotice === 'unreadable' || unverified || queueFollowUps.unverified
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
