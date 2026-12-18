import { useEffect, useMemo, useRef, useState } from 'react'
import { ListRow } from '../components/list/ListGroup'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import { PickerModal } from '../components/sheets/PickerModal'
import { loadHosts, peekHosts } from '../host-catalog/host-store'
import type { HostProfile } from '../host-catalog/host-profile'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { isMethodNotFoundRefusal } from '../transport/rpc/rpc-acceptance-policies'
import { useHostStatusGates } from '../transport/connection/host-status-gates'
import { subscribeSharedClientEvents } from '../transport/connection/shared-client-events'
import { useFocusedSettingsHostClients } from './settings-host-client-connections'
import { SettingsEmptyRow, SettingsScreen, SettingsSection } from './settings-screen-frame'
import {
  HOST_CHAT_SWITCH_KEYS,
  isHostChatSettingKey,
  type HostChatSettingKey,
  type HostChatSettings
} from './host-chat-settings-model'
import { hostChatSettingsRead, hostChatSettingWrite } from './host-chat-settings-operations'
import { useHostChatQueueFollowUps } from './host-chat-queue-follow-ups'
import { createAnswerOrder } from './host-chat-answer-order'
import { idleStopLabel, idleStopOptions, switchCopy } from './host-chat-settings-copy'
import { HostChatRereadRow, HostChatWriteNote } from './host-chat-settings-notices'

type WriteNotice = 'failed' | 'unconfirmed' | 'unreadable'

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
  const [writeNotice, setWriteNotice] = useState<WriteNotice | null>(null)
  const [pendingWrites, setPendingWrites] = useState(0)
  // A lost write reply left a guess on screen that no read of this computer has replaced yet.
  const [unverified, setUnverified] = useState(false)
  // Kept apart from writeNotice so a later queue write can't hide this lock's Retry.
  const [recoveryFailed, setRecoveryFailed] = useState(false)
  const writeQueue = useRef<Promise<void>>(Promise.resolve())
  const [answers] = useState(createAnswerOrder)
  // Writes snapshot this, not render state, so a queued write sees the settled result of the one before.
  const settingsRef = useRef<HostChatSettings | null>(null)
  const settingsOwner = useRef<RpcClient | null>(null)
  // Bumped on disconnect: a reconnect may hand back the same client, which must read again first.
  const acquisition = useRef(0)
  const showSettings = (owner: RpcClient, next: HostChatSettings, epoch: number) => {
    if (epoch === acquisition.current) {
      settingsRef.current = next
      settingsOwner.current = owner
      setShown({ client: owner, settings: next })
    }
  }
  const [idlePickerOpen, setIdlePickerOpen] = useState(false)

  useEffect(() => {
    if (!client) {
      acquisition.current += 1
      settingsRef.current = null
      settingsOwner.current = null
      setShown(null)
      setIdlePickerOpen(false)
      return
    }
    let cancelled = false
    const epoch = acquisition.current
    const read = answers.beginRead()
    const generation = client.getGeneration?.()
    setReadFailed(false)
    void hostChatSettingsRead
      .request(client)
      .catch(() => null)
      .then((reply) => {
        if (cancelled) {
          return
        }
        // A snapshot from before a transport migration may be stale, so read again.
        if (reply !== null && client.getGeneration?.() !== generation) {
          setReadAttempt((attempt) => attempt + 1)
          return
        }
        // A newer answer already showed; one from an earlier acquisition showed nothing, so read again.
        if (!read.current()) {
          if (settingsOwner.current !== client) {
            setReadAttempt((attempt) => attempt + 1)
          }
          return
        }
        const verdict = reply === null ? null : hostChatSettingsRead.interpret(reply)
        // A refused reread reports nothing current: keep what's shown, its lock and Retry.
        // Only a computer without settings.get is too old; any other refusal can be retried.
        if (
          !verdict?.accepted &&
          (reply === null || settingsOwner.current === client || !isMethodNotFoundRefusal(reply))
        ) {
          setReadFailed(true)
          return
        }
        read.land()
        showSettings(client, verdict?.accepted ? (verdict.value ?? {}) : {}, epoch)
        setUnverified(false)
        setRecoveryFailed(false)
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

  useEffect(() => {
    if (!client) {
      return
    }
    // The computer enforces its own value, so a desktop edit must reach these rows too. A fresh
    // ready may follow changes this stream missed.
    return subscribeSharedClientEvents(client, (event) => {
      if (
        (event.type === 'settingsChanged' && event.keys.some(isHostChatSettingKey)) ||
        (event.type === 'ready' && !('joined' in event))
      ) {
        setReadAttempt((attempt) => attempt + 1)
      }
    })
  }, [client])

  // One change at a time, so a rollback snapshot never holds another pending change. Each run gets
  // the acquisition it started in, as its outcome is stale once a reconnect has started over.
  function mutate(run: (epoch: number) => Promise<void>): Promise<void> {
    setPendingWrites((count) => count + 1)
    setWriteNotice(null)
    writeQueue.current = writeQueue.current
      .then(() => run(acquisition.current))
      .catch(() => {})
      .finally(() => setPendingWrites((count) => count - 1))
    return writeQueue.current
  }
  const saving = pendingWrites > 0
  // A guess left on screen locks its own controls until the computer reports that value again.
  const locked = saving || unverified
  const queueLocked = saving || queueFollowUps.unverified || queueFollowUps.writing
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
    return mutate(async (epoch) => {
      const previous = settingsRef.current
      if (!previous) {
        return
      }
      answers.landNow()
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
          answers.landNow()
          showSettings(client, verdict.value, epoch)
          // The reply is current, so a failed reread no longer applies; another editor may have replaced the pick.
          if (epoch === acquisition.current) {
            setReadFailed(false)
            setWriteNotice((notice) => (verdict.value[key] === value ? notice : 'unconfirmed'))
          }
          return
        }
      } catch {
        // A lost reply, or an error the host sent after applying it: reread below.
      }
      // A reconnect since started over: this write's outcome belongs to the old connection.
      if (epoch !== acquisition.current) {
        return
      }
      // The host may have saved it: keep the lock until it reports what it kept.
      setUnverified(true)
      const rereadGeneration = client.getGeneration?.()
      const rereadRank = answers.beginRead()
      const reread = await hostChatSettingsRead.request(client).then(
        (reply) => hostChatSettingsRead.interpret(reply),
        () => null
      )
      if (epoch !== acquisition.current) {
        return
      }
      // A newer read already replaced the guess, its lock and the settings this would show.
      if (!rereadRank.current()) {
        setWriteNotice('unconfirmed')
        return
      }
      // A refused or pre-migration reread reports nothing current, so the guess and its lock stay.
      const current = reread?.accepted && client.getGeneration?.() === rereadGeneration
      if (current) {
        rereadRank.land()
        showSettings(client, reread.value ?? {}, epoch)
        setUnverified(false)
      } else if (client.getGeneration?.() !== rereadGeneration) {
        setReadAttempt((attempt) => attempt + 1)
      }
      setRecoveryFailed(!current)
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
  // Its own live report and capability gate it, so it shows even while the other settings load.
  const queueSection = (first: boolean) =>
    queueFollowUps.value === null ? null : (
      <SettingsSection
        first={first}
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
              disabled={queueLocked}
              onValueChange={(next) =>
                void mutate(async (epoch) => {
                  const outcome = await queueFollowUps.write(next)
                  // The lock and Retry live on the shared preference; the notice belongs to this acquisition.
                  if (epoch === acquisition.current && outcome !== 'saved') {
                    setWriteNotice(outcome)
                  }
                })
              }
              testID="host-chat-nativeChatQueueFollowUps"
            />
          }
        />
      </SettingsSection>
    )
  // A guess left by a write whose reply and reread were lost: Retry reads it again.
  const queueReread = queueFollowUps.unverified && !queueFollowUps.writing
  const rereadRow = (settingsReread: boolean) =>
    !saving && (settingsReread || queueReread) ? (
      <HostChatRereadRow
        t={t}
        onPress={() => {
          if (settingsReread) {
            setReadAttempt((attempt) => attempt + 1)
          }
          if (queueReread) {
            queueFollowUps.recheck()
          }
        }}
      />
    ) : null
  const queueUnverified = queueFollowUps.unverified
  const notice = (
    <HostChatWriteNote
      t={t}
      kind={
        writeNotice === 'failed'
          ? 'failed'
          : writeNotice !== null || ((unverified || queueUnverified) && !saving)
            ? 'unconfirmed'
            : null
      }
      stale={readFailed || writeNotice === 'unreadable' || unverified || queueUnverified}
    />
  )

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
      {client && settings === null ? (
        <>
          <SettingsSection first>
            <SettingsEmptyRow>
              {readFailed
                ? t(
                    'settings.hostChatSettings.loadFailed',
                    'Couldn’t load this computer’s chat settings.'
                  )
                : t('settings.hostChatSettings.loading', 'Loading…')}
            </SettingsEmptyRow>
            {readFailed ? (
              <ListRow
                title={t('common.retry', 'Retry')}
                accent
                onPress={() => setReadAttempt((attempt) => attempt + 1)}
                testID="host-chat-settings-retry"
              />
            ) : null}
          </SettingsSection>
          {queueSection(false)}
          {notice}
          {rereadRow(false)}
        </>
      ) : !client || settings === null ? (
        <SettingsSection first>
          <SettingsEmptyRow>
            {t(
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
          {queueSection(switches.length === 0)}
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
          {notice}
          {rereadRow(unverified && (readFailed || recoveryFailed))}
        </>
      )}
    </SettingsScreen>
  )
}
