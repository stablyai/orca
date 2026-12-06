import { Check, Laptop, Server } from 'lucide-react'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { WakaTimeHostStatusEntry } from '@/runtime/wakatime/wakatime-status-store'
import type { PublicKnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { WakaTimeStatusSnapshot } from '../../../../shared/wakatime/wakatime-types'

export function formatCompactWakaTimeToday(snapshot: WakaTimeStatusSnapshot): string {
  if (!snapshot.enabled) {
    return 'Off'
  }
  if (snapshot.paused) {
    return 'Paused'
  }
  if (!snapshot.hasApiKey) {
    return 'WakaTime'
  }
  if (snapshot.cliState === 'downloading') {
    return 'Installing…'
  }
  if (snapshot.connectionState === 'invalid-key') {
    return 'Invalid key'
  }
  if (snapshot.connectionState === 'offline') {
    return snapshot.today?.text ? `${snapshot.today.text} (offline)` : 'Offline'
  }
  if (snapshot.today?.text) {
    return snapshot.today.text
  }
  return 'WakaTime'
}

function formatHostRowBadge(entry: WakaTimeHostStatusEntry | undefined): string {
  if (!entry || entry.status === 'loading') {
    return '…'
  }
  if (entry.status === 'unsupported') {
    return 'Update'
  }
  if (entry.status === 'unavailable' || !entry.snapshot) {
    return 'Offline'
  }
  if (!entry.snapshot.enabled) {
    return 'Off'
  }
  if (entry.snapshot.paused) {
    return 'Paused'
  }
  if (!entry.snapshot.hasApiKey) {
    return 'Fallback'
  }
  return entry.snapshot.today?.text ?? 'Ready'
}

type WakaTimeStatusHostMenuProps = {
  connectedRemoteHosts: readonly PublicKnownRuntimeEnvironment[]
  allHostStatuses: ReadonlyMap<string, WakaTimeHostStatusEntry>
  displayedHostKey: string
  onSelectHostKey: (hostKey: string) => void
}

export function WakaTimeStatusHostMenu({
  connectedRemoteHosts,
  allHostStatuses,
  displayedHostKey,
  onSelectHostKey
}: WakaTimeStatusHostMenuProps): React.JSX.Element | null {
  const t = useTranslate()
  if (connectedRemoteHosts.length === 0) {
    return null
  }
  return (
    <>
      <DropdownMenuSeparator />
      <div className="px-2 py-1 text-3xs font-medium uppercase tracking-wide text-muted-foreground">
        {t('wakatime.statusBar.hostsSection', 'Hosts')}
      </div>
      <DropdownMenuItem
        onSelect={(event) => {
          event.preventDefault()
          onSelectHostKey('local')
        }}
      >
        <Laptop className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">
          {t('wakatime.statusBar.localHost', 'Local')}
        </span>
        <span className="shrink-0 font-mono text-2xs text-muted-foreground">
          {formatHostRowBadge(allHostStatuses.get('local'))}
        </span>
        {displayedHostKey === 'local' ? <Check className="size-3 shrink-0" /> : null}
      </DropdownMenuItem>
      {connectedRemoteHosts.map((env) => {
        const entry = allHostStatuses.get(env.id)
        const selected = displayedHostKey === env.id
        return (
          <DropdownMenuItem
            key={env.id}
            onSelect={(event) => {
              event.preventDefault()
              onSelectHostKey(env.id)
            }}
          >
            <Server className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{env.name}</span>
            <span className="shrink-0 font-mono text-2xs text-muted-foreground">
              {formatHostRowBadge(entry)}
            </span>
            {selected ? <Check className="size-3 shrink-0" /> : null}
          </DropdownMenuItem>
        )
      })}
    </>
  )
}
