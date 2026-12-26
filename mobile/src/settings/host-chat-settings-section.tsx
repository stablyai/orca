import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'expo-router'
import { LIST_LEADING_INSET, ListRow } from '../components/list/ListGroup'
import { loadHosts, peekHosts } from '../host-catalog/host-store'
import type { HostProfile } from '../host-catalog/host-profile'
import { useHostDisplay } from '../host-descriptors/use-host-display'
import { MachineGlyph } from '../home/MobileHomeDesktopRow'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { SettingsEmptyRow, SettingsSection } from './settings-screen-frame'

function HostChatSettingsRow({ host, onPress }: { host: HostProfile; onPress: () => void }) {
  const colors = useMobileColors()
  const display = useHostDisplay(host)
  return (
    <ListRow
      title={host.name}
      leading={<MachineGlyph kind={display.machineKind} size={18} color={colors.textSecondary} />}
      navigates
      onPress={onPress}
    />
  )
}

/** Each paired computer's own chat settings, which apply to every device that uses it. */
export function HostChatSettingsSection() {
  const t = useMobileTranslation()
  const router = useRouter()
  const [hosts, setHosts] = useState<HostProfile[]>(() => peekHosts() ?? [])
  const [loadFailed, setLoadFailed] = useState(false)
  const load = useCallback(() => {
    setLoadFailed(false)
    // On failure keep any cached hosts; with none, offer a retry instead of hiding the section.
    void loadHosts().then(setHosts, () => setLoadFailed(true))
  }, [])
  useEffect(load, [load])
  const showRetry = loadFailed && hosts.length === 0
  if (hosts.length === 0 && !showRetry) {
    return null
  }
  return (
    <SettingsSection
      title={t('settings.hostChatSettings.sectionTitle', 'On your computers')}
      separatorInset={LIST_LEADING_INSET}
      footer={t(
        'settings.hostChatSettings.sectionFooter',
        'Agent defaults, naming, usage limits and idle agents are set on each computer and apply on every device.'
      )}
    >
      {showRetry ? (
        <>
          <SettingsEmptyRow>
            {t('settings.hostChatSettings.hostsLoadFailed', 'Couldn’t load your computers.')}
          </SettingsEmptyRow>
          <ListRow title={t('common.retry', 'Retry')} accent onPress={load} />
        </>
      ) : null}
      {hosts.map((host) => (
        <HostChatSettingsRow
          key={host.id}
          host={host}
          onPress={() =>
            router.push({ pathname: '/host-chat-settings', params: { hostId: host.id } })
          }
        />
      ))}
    </SettingsSection>
  )
}
