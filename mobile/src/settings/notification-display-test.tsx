import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ListRow } from '../components/list/ListGroup'
import { useAllHostClients } from '../transport/connection/use-all-host-clients'
import { useShownRead } from '../account/computers/use-account-computers'
import { loadHostCatalog } from '../host-catalog/host-store'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SettingsNote, SettingsSection } from './settings-screen-frame'
import { HostUpdateNotice } from '../host-update-notice/HostUpdateNotice'
import { startNotificationDisplayTest } from './notification-display-test-run'

export function NotificationDisplayTest({ onTroubleshoot }: { onTroubleshoot: () => void }) {
  const t = useMobileTranslation()
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  const [sending, setSending] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  // Connected hosts too old to push; each shows the update notice under the test.
  const [outdatedHostIds, setOutdatedHostIds] = useState<readonly string[]>([])
  const onFailed = useCallback(
    () =>
      setMessage(
        t('settings.notificationDisplayTest.loadFailed', 'Could not load paired desktops.')
      ),
    [t]
  )
  const hosts = useShownRead(loadHostCatalog, { onFailed })
  const hostIds = useMemo(() => hosts?.map((host) => host.id) ?? [], [hosts])
  const outdatedShown = outdatedHostIds.filter((hostId) => hostIds.includes(hostId))
  const clients = useAllHostClients(hostIds)
  const run = async () => {
    if (pending.current !== null) {
      return
    }
    const controller = new AbortController()
    pending.current = controller
    setSending(true)
    setMessage(null)
    setOutdatedHostIds([])
    try {
      const result = await startNotificationDisplayTest(hostIds, clients, controller.signal, t)
      if (!controller.signal.aborted) {
        setMessage(result.message)
        setOutdatedHostIds(result.outdatedHostIds)
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setMessage(
          error instanceof Error
            ? error.message
            : t('settings.notificationDisplayTest.sendFailed', 'Could not send push test.')
        )
      }
    } finally {
      controller.abort()
      pending.current = null
      setSending(false)
    }
  }
  return (
    <SettingsSection
      title={t(
        'settings.notificationDisplayTest.troubleReceivingAlerts',
        'Having trouble receiving alerts?'
      )}
      footer={
        <>
          <SettingsNote>
            {t(
              'settings.notificationDisplayTest.description',
              'Test push delivery, or a local notification when push is unavailable.'
            )}
          </SettingsNote>
          {message ? <SettingsNote alert>{message}</SettingsNote> : null}
        </>
      }
    >
      <ListRow
        key="send"
        title={t('settings.notificationDisplayTest.sendButton', 'Send test notification')}
        value={sending ? t('settings.notificationDisplayTest.sending', 'Sending…') : undefined}
        accessibilityLabel={
          sending
            ? t('settings.notificationDisplayTest.sending', 'Sending…')
            : t('settings.notificationDisplayTest.sendButton', 'Send test notification')
        }
        disabled={sending}
        onPress={() => void run()}
      />
      {outdatedShown.map((hostId) => (
        <HostUpdateNotice
          key={hostId}
          hostId={hostId}
          variant="row"
          feature={t(
            'settings.notificationDisplayTest.needsNewerOrca',
            'Push notifications need a newer version.'
          )}
        />
      ))}
      <ListRow
        key="troubleshoot"
        title={t('settings.notificationDisplayTest.troubleshooting', 'Troubleshooting')}
        navigates
        onPress={onTroubleshoot}
      />
    </SettingsSection>
  )
}
