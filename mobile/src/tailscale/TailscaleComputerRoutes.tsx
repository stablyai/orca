import { useEffect, useState, useSyncExternalStore } from 'react'
import { isTailscaleEndpoint } from '../../../src/shared/remote-runtime/remote-runtime-tailscale-hint'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import { ListRow } from '../components/list/ListGroup'
import { formatEndpoint } from '../diagnostics/host-reachability'
import { loadHostCatalog } from '../host-catalog/host-store'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SettingsNote, SettingsSection } from '../settings/settings-screen-frame'
import { useOptionalRpcClientContext } from '../transport/connection/rpc-client-context-contract'
import { pairedPeerFingerprint } from '../transport/encryption/paired-peer-fingerprint'
import { readSystemRoutes, setSystemRoute, subscribeTailscale } from './tailscale'

type Computer = { id: string; name: string; endpoint: string; peer: string }

export function TailscaleComputerRoutes() {
  const t = useMobileTranslation()
  const clients = useOptionalRpcClientContext()
  const routes = useSyncExternalStore(subscribeTailscale, readSystemRoutes, readSystemRoutes)
  const [computers, setComputers] = useState<Computer[]>([])
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let disposed = false
    void loadHostCatalog().then(
      (hosts) => {
        if (disposed) {
          return
        }
        setComputers(
          hosts.flatMap(({ id, name, endpoint, publicKeyB64 }) => {
            if (!isTailscaleEndpoint(endpoint)) {
              return []
            }
            const peer = pairedPeerFingerprint(publicKeyB64)
            return peer ? [{ id, name, endpoint, peer }] : []
          })
        )
      },
      () => {}
    )
    return () => {
      disposed = true
    }
  }, [])

  async function changeRoute(peer: string, enabled: boolean) {
    setSaving(true)
    setFailed(false)
    try {
      await setSystemRoute(peer, enabled)
    } catch {
      setFailed(true)
      return
    } finally {
      setSaving(false)
    }
    for (const entry of clients?.getAllClients() ?? []) {
      if (entry.pairedPeerFingerprint === peer && entry.client.getActivePath?.() === 'tailscale') {
        clients?.refreshHostClient(entry.hostId)
      }
    }
  }

  if (!computers.length) {
    return null
  }
  return (
    <SettingsSection
      title={t('tailscale.systemNetwork', 'Use system network')}
      footer={
        failed ? (
          <SettingsNote error>
            {t('tailscale.routeFailed', 'Couldn’t save the network choice. Try again.')}
          </SettingsNote>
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
              disabled={saving}
              onValueChange={(enabled) => void changeRoute(peer, enabled)}
            />
          }
        />
      ))}
    </SettingsSection>
  )
}
