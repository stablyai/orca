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
import { SettingsEmptyRow, SettingsScreen, SettingsSection } from './settings-screen-frame'
import {
  HOST_CHAT_SWITCH_KEYS,
  type HostChatSettingKey,
  type HostChatSettings,
  type HostChatSwitchKey
} from './host-chat-settings-model'
import { hostChatSettingsRead, hostChatSettingWrite } from './host-chat-settings-operations'
import { useHostChatQueueFollowUps } from './host-chat-queue-follow-ups'
import { WriteNoticeSection, type WriteNotice } from './host-chat-settings-write-notes'
import {
  isCleanupOptOut,
  splitLegacyCleanupRetries,
  useHostWorkspaceSettingsSections
} from './host-workspace-settings-sections'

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
  const [writeNotice, setWriteNotice] = useState<WriteNotice | null>(null)
  const [rereadPending, setRereadPending] = useState(false)
  // Lost cleanup opt-outs outlive unrelated writes: a reread showing Off can't establish them.
  const [cleanupRetries, setCleanupRetries] = useState<readonly HostChatSettingKey[]>([])
  // Resends a refused change.
  const [retryWrite, setRetryWrite] = useState<{
    key: HostChatSettingKey
    value: HostChatSettings[HostChatSettingKey]
  } | null>(null)
  const [pendingWrites, setPendingWrites] = useState(0)
  const writeQueue = useRef<Promise<void>>(Promise.resolve())
  const writesStarted = useRef(0)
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
    const writesAtStart = writesStarted.current
    setReadFailed(false)
    void hostChatSettingsRead
      .request(client)
      .then((reply) => {
        const verdict = hostChatSettingsRead.interpret(reply)
        // A write that started after this read already replied with newer settings.
        if (!cancelled && writesAtStart === writesStarted.current) {
          showSettings(verdict.accepted ? (verdict.value ?? {}) : {})
        }
        if (!cancelled) {
          setRereadPending(false)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setReadFailed(true)
          setRereadPending(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [client, readAttempt])

  const reportsSplitCleanup = settings?.deleteOrcaChatsWithWorkspace !== undefined
  useEffect(() => {
    if (reportsSplitCleanup && cleanupRetries.includes('deleteChatHistoryWithWorkspace')) {
      setCleanupRetries(splitLegacyCleanupRetries)
    }
    // Resending the combined key would overwrite split values another client may have set.
    if (reportsSplitCleanup && retryWrite?.key === 'deleteChatHistoryWithWorkspace') {
      setRetryWrite(null)
      // Its "Try again" notice goes too; other pending opt-outs still show theirs.
      setWriteNotice((notice) => (notice === 'failed' ? null : notice))
    }
  }, [reportsSplitCleanup, cleanupRetries, retryWrite])

  // One change at a time, so a rollback snapshot never holds another pending change.
  function mutate(run: () => Promise<void>): Promise<void> {
    setPendingWrites((count) => count + 1)
    setWriteNotice(null)
    setRetryWrite(null)
    writeQueue.current = writeQueue.current
      .then(run)
      .catch(() => {})
      .finally(() => setPendingWrites((count) => count - 1))
    return writeQueue.current
  }
  const saving = pendingWrites > 0

  function write<K extends HostChatSettingKey>(key: K, value: HostChatSettings[K]): Promise<void> {
    if (!client || !settings) {
      return Promise.resolve()
    }
    const settleCleanupRetry = () => setCleanupRetries((keys) => keys.filter((k) => k !== key))
    if (!isCleanupOptOut(key, value)) {
      settleCleanupRetry()
    }
    return mutate(async () => {
      const previous = settingsRef.current
      if (!previous) {
        return
      }
      // Only writes that reply with full settings make an earlier read stale.
      writesStarted.current += 1
      showSettings({ ...previous, [key]: value })
      try {
        const reply = await hostChatSettingWrite.request(client, { [key]: value })
        const verdict = hostChatSettingWrite.interpret(reply)
        if (!verdict.accepted || !verdict.value) {
          throw new Error('refused')
        }
        showSettings(verdict.value)
        settleCleanupRetry()
      } catch (error) {
        if (isRpcDeliveryUnknown(error)) {
          // The host may have saved it; show what it kept rather than guessing.
          setWriteNotice('unconfirmed')
          setRereadPending(true)
          if (isCleanupOptOut(key, value)) {
            setCleanupRetries((keys) => (keys.includes(key) ? keys : [...keys, key]))
          }
          setReadAttempt((attempt) => attempt + 1)
          return
        }
        // Revert only this key, then reread: this write may have discarded a pending read.
        showSettings({ ...(settingsRef.current ?? previous), [key]: previous[key] })
        setWriteNotice('failed')
        // A reread may have replaced the shown value, so only an opt-out is safe to resend.
        if (isCleanupOptOut(key, value)) {
          setRetryWrite({ key, value })
        }
        setReadAttempt((attempt) => attempt + 1)
      }
    })
  }

  const title = t('settings.hostChatSettings.title', 'Settings on {{name}}', {
    name: host?.name ?? t('settings.hostChatSettings.thisComputer', 'this computer')
  })
  const workspace = useHostWorkspaceSettingsSections({
    settings,
    write: (key, value) => void write(key, value),
    connected: client !== null,
    saving,
    hostName: host?.name,
    t
  })
  const idleStop = settings?.nativeChatIdleStopMinutes
  const switches = HOST_CHAT_SWITCH_KEYS.filter((key) => settings?.[key] !== undefined)
  const empty =
    settings !== null &&
    switches.length === 0 &&
    idleStop === undefined &&
    queueFollowUps.value === null &&
    !workspace.hasRows
  const queueTitle = t('settings.hostChatSettings.queueFollowUpsTitle', 'Queue follow-ups')

  return (
    <SettingsScreen
      title={title}
      onBack={onBack}
      overlays={
        <BottomDrawerModalHost>
          {workspace.overlays}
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
            {t('settings.hostChatSettings.loadFailed', 'Couldn’t load this computer’s settings.')}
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
                  'Connect to this computer to change its settings.'
                )}
          </SettingsEmptyRow>
        </SettingsSection>
      ) : empty ? (
        <SettingsSection first>
          <SettingsEmptyRow>
            {t(
              'settings.hostChatSettings.unsupported',
              'Update Orca on this computer to change its settings here.'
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
                      void mutate(async () => {
                        const result = await queueFollowUps.write(next)
                        if (result !== 'saved') {
                          // Its reread runs unawaited, so the switch shows the last reported value.
                          setWriteNotice(result === 'refused' ? 'failed' : 'unconfirmedReported')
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
                disabled={saving}
                onPress={() => setIdlePickerOpen(true)}
                testID="host-chat-idle-stop"
              />
            </SettingsSection>
          ) : null}
          {workspace.sections}
          <WriteNoticeSection
            t={t}
            notice={writeNotice ?? (cleanupRetries.length > 0 ? 'unconfirmed' : null)}
            rereadPending={rereadPending}
            readFailed={readFailed}
            saving={saving}
            retries={[
              ...(retryWrite ? [retryWrite] : []),
              ...cleanupRetries
                .filter((key) => key !== retryWrite?.key)
                .map((key) => ({ key, value: false }))
            ]}
            onRetry={(retries) => retries.forEach(({ key, value }) => void write(key, value))}
          />
        </>
      )}
    </SettingsScreen>
  )
}
