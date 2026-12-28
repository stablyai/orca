import { useEffect, useState } from 'react'
import { Clock, KeyRound, ServerOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { tailscalePingCommand } from '../../../../../../../shared/remote-runtime/remote-runtime-tailscale-hint'
import {
  remoteRuntimeDownForLabel,
  remoteRuntimeTailscaleHintLabel
} from './remote-runtime-recovery-copy'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) {
      return
    }
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

/** The one look for "this remote work is recovering", shared by the pane and server notices. */
export function RemoteRuntimeRecoveryCard({
  icon,
  title,
  body,
  downSince = null,
  tailscaleHost = null,
  action = null,
  data
}: {
  icon: 'retrying' | 'waiting' | 'sign-in' | 'stopped'
  title: string
  body?: string
  downSince?: number | null
  tailscaleHost?: string | null
  action?: { label: string; onClick: () => void } | null
  data: Record<`data-${string}`, string>
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const now = useNow(downSince !== null)
  return (
    <div
      className="pointer-events-none absolute inset-x-3 bottom-3 z-30 @container flex justify-center"
      {...data}
    >
      <div
        className="pointer-events-auto flex w-full max-w-xl flex-col gap-3 @sm:flex-row @sm:items-center rounded-md border border-border bg-card/95 px-3 py-3 text-card-foreground shadow-xs backdrop-blur-[1px]"
        role="status"
        aria-live="polite"
      >
        <div className="flex min-w-0 flex-1 items-start gap-3 @sm:items-center">
          <div className="hidden size-8 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground @3xs:flex">
            {icon === 'retrying' ? (
              <LoadingSpinner className="size-4" />
            ) : icon === 'sign-in' ? (
              <KeyRound className="size-4" />
            ) : icon === 'waiting' ? (
              <Clock className="size-4" />
            ) : (
              <ServerOff className="size-4" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-2 @sm:flex-nowrap">
              <div className="line-clamp-4 min-w-0 text-sm font-semibold break-words @sm:block @sm:truncate">
                {title}
              </div>
              {downSince !== null ? (
                // Why hidden: a per-second tick inside the live region would re-announce the whole card.
                <div
                  aria-hidden="true"
                  className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground"
                >
                  {remoteRuntimeDownForLabel(now - downSince, t, intlLocale)}
                </div>
              ) : null}
            </div>
            {body ? (
              <div className="mt-0.5 text-xs leading-5 text-muted-foreground">{body}</div>
            ) : null}
            {tailscaleHost ? (
              <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground @sm:flex-nowrap">
                <span className="min-w-0 @sm:shrink-0">{remoteRuntimeTailscaleHintLabel(t)}</span>
                <code className="min-w-0 rounded-sm bg-muted px-1.5 py-0.5 font-mono break-all select-text @sm:truncate">
                  {tailscalePingCommand(tailscaleHost)}
                </code>
              </div>
            ) : null}
          </div>
        </div>
        {action ? (
          <Button
            size="sm"
            className="h-auto min-h-8 whitespace-normal @sm:whitespace-nowrap"
            onClick={action.onClick}
          >
            {action.label}
          </Button>
        ) : null}
      </div>
    </div>
  )
}
