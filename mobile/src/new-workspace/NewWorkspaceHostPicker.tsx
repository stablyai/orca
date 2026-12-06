import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'expo-router'
import { ListRow } from '../ui/components/ListRow'
import { ListSection } from '../ui/components/ListSection'
import { Sheet } from '../ui/components/Sheet'
import { SheetHeader } from '../ui/components/sheet-header'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { triggerSelection } from '../platform/haptics/haptics'
import { hostPickerOptions } from '../host-catalog/selection/use-connected-host-picker'
import { selectConnectableHostProfiles } from '../host-catalog/host-catalog-selection'
import { loadHostCatalog } from '../host-catalog/host-store'
import type { HostProfile } from '../host-catalog/host-profile'

// Keep picker and loading drawer in the overlay’s window so the load can start as selection leaves.
export function NewWorkspaceHostPicker({
  hostIds,
  onPick
}: {
  hostIds: readonly string[]
  onPick: (hostId: string) => void
}) {
  const t = useMobileTranslation()
  const router = useRouter()
  const hosts = useOfferedHosts(hostIds)
  const [open, setOpen] = useState(true)
  const pickedRef = useRef(false)
  // Exit if no usable desktop remains; otherwise an invisible overlay would block Home.
  const nothingToPick = hosts !== null && hosts.length === 0
  useEffect(() => {
    if (nothingToPick) {
      router.back()
    }
  }, [nothingToPick, router])
  const close = () => setOpen(false)
  return (
    <Sheet
      visible={hosts !== null && !nothingToPick && open}
      onClose={close}
      onAfterClose={() => {
        if (!pickedRef.current) {
          router.back()
        }
      }}
      header={
        <SheetHeader
          kind="picker"
          title={t('newWorkspace.hostPicker.newWorkspaceOn', 'New workspace on')}
          onClose={close}
          closeLabel={t('common.close', 'Close')}
        />
      }
    >
      <ListSection variant="plain" className="pt-2">
        {hostPickerOptions(hosts ?? []).map((option) => (
          <ListRow
            key={option.value}
            title={option.label}
            subtitle={option.subtitle}
            onPress={() => {
              // As the picker it replaces: picking an option ticks.
              triggerSelection()
              pickedRef.current = true
              onPick(option.value)
              close()
            }}
          />
        ))}
      </ListSection>
    </Sheet>
  )
}

// Preserve offered order; null is loading and empty is unreadable/unavailable.
function useOfferedHosts(hostIds: readonly string[]): HostProfile[] | null {
  const [hosts, setHosts] = useState<HostProfile[] | null>(null)
  const key = hostIds.join(',')
  useEffect(() => {
    let live = true
    void loadHostCatalog()
      .then((catalog) => {
        const profiles = new Map(
          selectConnectableHostProfiles(catalog).map((host) => [host.id, host] as const)
        )
        return key.split(',').flatMap((hostId) => profiles.get(hostId) ?? [])
      })
      .catch(() => [])
      .then((offered) => {
        if (live) {
          setHosts(offered)
        }
      })
    return () => {
      live = false
    }
  }, [key])
  return hosts
}
