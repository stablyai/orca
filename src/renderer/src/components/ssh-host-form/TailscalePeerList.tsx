import { useEffect, useState } from 'react'
import type { TailscalePeer } from '../../../../shared/network/tailscale-status'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Button } from '../ui/button'

type TailscalePeerListProps = {
  selectedHost: string
  onSelect: (peer: TailscalePeer) => void
}

/** Renders nothing without Tailscale, so the form is unchanged for everyone else. */
export function TailscalePeerList({
  selectedHost,
  onSelect
}: TailscalePeerListProps): React.JSX.Element | null {
  const t = useTranslate()
  const [peers, setPeers] = useState<TailscalePeer[]>([])

  useEffect(() => {
    let cancelled = false
    void window.api.ssh
      .listTailscalePeers()
      .then((next) => {
        if (!cancelled) {
          setPeers(next)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  if (peers.length === 0) {
    return null
  }

  return (
    <div className="col-span-2 space-y-1.5">
      <p className="text-sm font-medium">
        {t('auto.components.ssh.host.form.TailscalePeerList.title', 'Tailscale peers')}
      </p>
      <ul className="max-h-36 overflow-y-auto rounded-md border border-border p-1 scrollbar-sleek">
        {peers.map((peer) => (
          <li key={peer.ip}>
            <Button
              type="button"
              variant={selectedHost === peer.address ? 'secondary' : 'ghost'}
              size="sm"
              aria-pressed={selectedHost === peer.address}
              className="w-full justify-start"
              onClick={() => onSelect(peer)}
            >
              <span
                aria-hidden="true"
                className={cn(
                  'size-2 shrink-0 rounded-full',
                  peer.online ? 'bg-status-success' : 'bg-muted-foreground/40'
                )}
              />
              <span className="truncate">{peer.hostname}</span>
              <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                {peer.os}
                {' · '}
                {peer.online
                  ? t('auto.components.ssh.host.form.TailscalePeerList.online', 'Online')
                  : t('auto.components.ssh.host.form.TailscalePeerList.offline', 'Offline')}
                {peer.latencyMs === undefined
                  ? null
                  : ` · ${t('auto.components.ssh.host.form.TailscalePeerList.latency', '{{value0}} ms', { value0: peer.latencyMs })}`}
              </span>
            </Button>
          </li>
        ))}
      </ul>
    </div>
  )
}
