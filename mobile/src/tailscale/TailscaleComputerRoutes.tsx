import { useCallback, useRef, useState, useSyncExternalStore } from 'react'
import { useFocusEffect } from 'expo-router'
import { isTailscaleEndpoint } from '../../../src/shared/remote-runtime/remote-runtime-tailscale-hint'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import { ListRow } from '../components/list/ListGroup'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { formatEndpoint } from '../diagnostics/host-reachability'
import { hostListMutationsSettled } from '../host-catalog/host-list-mutation-queue'
import { loadStoredHostProfiles, withoutOtherSignIns } from '../host-catalog/host-metadata-store'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SettingsNote, SettingsSection } from '../settings/settings-screen-frame'
import { pairedPeerFingerprint } from '../transport/encryption/paired-peer-fingerprint'
import {
  readSystemRoutes,
  resetUnreadableRoutes,
  retrySystemRoutes,
  setSystemRoute,
  subscribeTailscale
} from './tailscale'

type Computer = { id: string; name: string; endpoint: string; peer: string }

async function loadComputers(): Promise<Computer[] | null> {
  await hostListMutationsSettled()
  const stored = await loadStoredHostProfiles()
  if (!stored) {
    return null
  }
  const hosts = await withoutOtherSignIns(stored)
  return hosts.flatMap(({ id, name, endpoint, publicKeyB64 }) => {
    if (!isTailscaleEndpoint(endpoint)) {
      return []
    }
    const peer = pairedPeerFingerprint(publicKeyB64)
    return peer ? [{ id, name, endpoint, peer }] : []
  })
}

export function TailscaleComputerRoutes() {
  const t = useMobileTranslation()
  const routes = useSyncExternalStore(subscribeTailscale, readSystemRoutes, readSystemRoutes)
  const [computers, setComputers] = useState<Computer[] | null>([])
  const [loading, setLoading] = useState(false)
  const revision = useRef(0)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const [reset, setReset] = useState(false)

  const refresh = useCallback(async () => {
    const current = ++revision.current
    setLoading(true)
    const next = await loadComputers().catch(() => null)
    if (current === revision.current) {
      setComputers(next)
      setLoading(false)
    }
  }, [])

  useFocusEffect(
    useCallback(() => {
      void refresh()
      return () => {
        revision.current++
      }
    }, [refresh])
  )

  async function save(write: () => Promise<void>) {
    setSaving(true)
    setFailed(false)
    try {
      await write()
    } catch {
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }

  const title = t('tailscale.systemNetwork', 'Use system network')
  const saveFailed = t('tailscale.routeFailed', 'Couldn’t save the network choice. Try again.')
  if (!routes) {
    const resetTitle = t('tailscale.resetRoutes', 'Reset network choices')
    return (
      <>
        <SettingsSection
          title={title}
          footer={
            <SettingsNote error>
              {failed
                ? saveFailed
                : t(
                    'tailscale.routesUnavailable',
                    'Couldn’t read your network choices. Direct connections to Tailscale addresses are paused.'
                  )}
            </SettingsNote>
          }
        >
          <ListRow
            accent
            title={t('common.retry', 'Retry')}
            disabled={saving}
            onPress={retrySystemRoutes}
          />
          <ListRow destructive title={resetTitle} busy={saving} onPress={() => setReset(true)} />
        </SettingsSection>
        <ConfirmModal
          visible={reset}
          title={resetTitle}
          message={t(
            'tailscale.resetRoutesMessage',
            'Clear saved network choices? All paired computers with Tailscale addresses will use built-in Tailscale.'
          )}
          destructive
          confirmLabel={resetTitle}
          onCancel={() => setReset(false)}
          onConfirm={() => void save(resetUnreadableRoutes)}
        />
      </>
    )
  }
  if (!computers) {
    return (
      <SettingsSection
        title={title}
        footer={
          <SettingsNote error>
            {t('tailscale.computersUnavailable', 'Couldn’t load your paired computers.')}
          </SettingsNote>
        }
      >
        <ListRow
          accent
          title={t('common.retry', 'Retry')}
          busy={loading}
          onPress={() => void refresh()}
        />
      </SettingsSection>
    )
  }
  if (!computers.length) {
    return null
  }
  return (
    <SettingsSection
      title={title}
      footer={
        failed ? (
          <SettingsNote error>{saveFailed}</SettingsNote>
        ) : (
          t(
            'tailscale.systemHint',
            'Turn this on for computers reached through another VPN. Changing the network restarts that computer’s direct connection.'
          )
        )
      }
    >
      {computers.map(({ id, name, endpoint, peer }) => (
        <ListRow
          key={id}
          title={name}
          subtitle={formatEndpoint(endpoint)}
          subtitleMono
          accessory={
            <MobileSwitch
              accessibilityLabel={t('tailscale.systemFor', 'Use system network for {{name}}', {
                name
              })}
              value={routes.has(peer)}
              disabled={saving || loading}
              onValueChange={(enabled) => void save(() => setSystemRoute(peer, enabled))}
            />
          }
        />
      ))}
    </SettingsSection>
  )
}
