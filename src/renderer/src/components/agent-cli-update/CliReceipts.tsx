import { useId, useRef, useState } from 'react'
import { Check, CircleAlert, Laptop, Loader2, Server } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { NoticeCloseButton } from '@/components/ui/notice-close-button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { getCurrentLocalPlatform } from '../../../../shared/execution-host/execution-host'
import { translateLocalExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import { useAppStore } from '@/store'
import type { CliReceipt } from '../../../../shared/updater/cli-receipts'
import { agentCliProductName } from './agent-cli-product-name'
import { retryReceipt, setNoticesMuted, useCliInbox } from './cli-inbox'

function working(row: CliReceipt, sending: Set<string>) {
  const retry = sending.has(row.key) || row.pendingRetry
  return row.outcome === 'pending' || (row.outcome === 'failed' && retry)
}

function Receipt({ row, host, pending }: { row: CliReceipt; host: string; pending: boolean }) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const panel = useId()
  const product = agentCliProductName(row.agent, t)
  const target = t('agentCliUpdate.cliOnHost', '{{cli}} on {{host}}', { cli: product, host })
  const label = `${target} · ${t('agentCliUpdate.failedChipLabel', 'Update failed: view error')}`
  const unavailable = t('agentCliUpdate.retryUnavailable', 'Retry unavailable')
  const reason = !row.disabled
    ? undefined
    : row.disabled === 'stale'
      ? t('agentCliUpdate.outdated', 'Outdated')
      : row.disabled === 'denied'
        ? t('agentCliUpdate.deniedRetry', 'Retry declined by host')
        : row.disabled === 'offline'
          ? t('agentCliUpdate.offline', 'Offline')
          : unavailable
  const failed = row.outcome === 'failed'
  return (
    <div>
      <div className="flex min-h-[27px] items-center gap-1.5">
        <span className="flex-1 truncate text-[13px] font-[450]">{product}</span>
        {row.outcome === 'succeeded' && (
          <>
            <span className="max-w-[60%] truncate text-[11.5px] text-(--notice-muted-foreground) tabular-nums">
              {row.previousVersion
                ? t('agentCliUpdate.versions', '{{installed}} → {{latest}}', {
                    installed: row.previousVersion,
                    latest: row.targetVersion
                  })
                : row.targetVersion}
            </span>
            <Check className="ml-1 size-3.5 text-status-success" />
          </>
        )}
        {row.outcome === 'interrupted' && (
          <span className="text-xs">{t('agentCliUpdate.unconfirmed', 'Unconfirmed')}</span>
        )}
        {(failed || pending) && (
          <span title={reason}>
            <Button
              variant="outline"
              size="notice-retry"
              aria-description={reason}
              disabled={pending || !!reason}
              onClick={() => void retryReceipt(row)}
            >
              {pending && !failed && !row.retryOfRequestId
                ? t('agentCliUpdate.updating', 'Updating…')
                : pending
                  ? t('agentCliUpdate.retrying', 'Retrying…')
                  : t('agentCliUpdate.retry', 'Retry')}
            </Button>
          </span>
        )}
        {failed ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                className="-mr-1 grid size-[22px] place-items-center rounded text-destructive hover:bg-destructive/10"
                aria-label={label}
                aria-expanded={open}
                aria-controls={panel}
                onClick={() => setOpen(!open)}
              >
                <CircleAlert className="size-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent>{label}</TooltipContent>
          </Tooltip>
        ) : (
          pending && <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
        )}
      </div>
      {failed && open && (
        <p id={panel} className="rounded-md bg-destructive/5 p-2 text-xs text-destructive">
          {row.failure === 'verification'
            ? t('agentCliUpdate.verifyError', 'Could not verify the installed version')
            : t('agentCliUpdate.installError', 'Installation failed for {{product}} {{version}}', {
                product,
                version: row.targetVersion
              })}
        </p>
      )}
    </div>
  )
}

function Results({ rows }: { rows: CliReceipt[] }) {
  const t = useTranslate()
  const environments = useAppStore((s) => s.runtimeEnvironments)
  const sending = useCliInbox((s) => s.sending)
  const names = new Map(environments.map((e) => [e.id, e.name]))
  const grouped = new Map<string, CliReceipt[]>()
  for (const row of rows) {
    const group = grouped.get(row.id) ?? []
    group.push(row)
    grouped.set(row.id, group)
  }
  const machines = [...grouped.values()]
    .map((group) => {
      const { aliases } = group[0]
      const local = aliases.includes('')
      const host = local
        ? getCurrentLocalPlatform() === 'darwin'
          ? t('agentCliUpdate.thisMac', 'This Mac')
          : translateLocalExecutionHostLabel(undefined, t)
        : (aliases.map((id) => names.get(id)).find(Boolean) ??
          t('agentCliUpdate.offline', 'Offline'))
      return { group, host, local }
    })
    .sort((a, b) => Number(b.local) - Number(a.local) || a.host.localeCompare(b.host))
  const updated = rows.filter((r) => r.outcome === 'succeeded').length
  const failed = rows.filter((r) => r.outcome === 'failed' && !working(r, sending)).length
  const active = rows.filter((r) => working(r, sending))
  const title = active.some((r) => r.retryOfRequestId || r.outcome === 'failed')
    ? t('agentCliUpdate.retryTitle', 'Retrying update')
    : active.length
      ? t('agentCliUpdate.initialTitle', 'Updating')
      : updated
        ? t('agentCliUpdate.autoTitle', 'CLI auto-updated')
        : failed
          ? t('agentCliUpdate.failTitle', 'CLI updates failed')
          : t('agentCliUpdate.cardLabel', 'Agent CLI updates')
  return (
    <div className="space-y-[11px] px-3.5 pt-[13px] pb-3">
      <div role="status" className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[13px] leading-[1.3] font-semibold tracking-[-0.01em]">{title}</h3>
        <span className="text-[11.5px] text-(--notice-muted-foreground) tabular-nums">
          {[
            updated &&
              t('agentCliUpdate.updatedTotal', '{{n}} updated', { count: updated, n: updated }),
            failed && t('agentCliUpdate.failedTotal', '{{n}} failed', { count: failed, n: failed })
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </div>
      <div
        className="scrollbar-sleek max-h-56 space-y-2.5 overflow-y-auto"
        style={{ maxHeight: 'min(14rem, 100dvh - 13rem)' }}
      >
        {machines.map(({ group, host, local }) => {
          const Icon = local ? Laptop : Server
          return (
            <section key={group[0].id} className="space-y-0.5">
              <h4 className="flex items-center gap-1 pb-0.5 text-[11px] leading-[1.3] font-medium text-(--notice-muted-foreground)">
                <Icon className="size-3 shrink-0 opacity-80" />
                <span className="truncate">{host}</span>
              </h4>
              {group.map((row) => (
                <Receipt key={row.key} row={row} host={host} pending={working(row, sending)} />
              ))}
            </section>
          )
        })}
      </div>
    </div>
  )
}

export function CliPill() {
  const t = useTranslate()
  const rows = useCliInbox((s) => s.rows)
  const muted = useCliInbox((s) => s.muted)
  const busy = useCliInbox((s) => s.rows.some((r) => working(r, s.sending)))
  const restore = () => void setNoticesMuted(false)
  const failures = rows.filter((r) => r.outcome === 'failed').length
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-cli-pill
          className="flex h-5 shrink-0 items-center gap-1 rounded-full bg-muted px-1.5 text-xs text-muted-foreground hover:bg-accent"
        >
          {busy ? (
            <Loader2 className="size-3 animate-spin motion-reduce:animate-none" />
          ) : failures > 0 ? (
            <CircleAlert className="size-3 text-destructive" />
          ) : rows.some((r) => r.outcome === 'interrupted') ? (
            <CircleAlert className="size-3" />
          ) : (
            <Check className="size-3 text-status-success" />
          )}
          {t('agentCliUpdate.sectionHeading', 'CLIs')}
          {!busy && failures > 0 && ` · ${failures}`}
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="end" tone="panel" className="w-[332px] max-w-[95vw]">
        <Results rows={rows} />
        {muted && (
          <Button variant="ghost" size="xs" className="mb-2 ml-1.5" onClick={restore}>
            {t('agentCliUpdate.restore', 'Restore notices')}
          </Button>
        )}
      </PopoverContent>
    </Popover>
  )
}

export function CliNotice() {
  const t = useTranslate()
  const rows = useCliInbox((s) => s.announcements)
  const card = useRef<HTMLDivElement>(null)
  const [quiet, setQuiet] = useState(false)
  const [closing, setClosing] = useState(false)
  async function close() {
    const node = card.current
    if (!node || closing) {
      return
    }
    setClosing(true)
    const pill = document.querySelector<HTMLElement>('[data-cli-pill]')
    if (node.contains(document.activeElement)) {
      pill?.focus({ preventScroll: true })
    }
    let flight: Animation | undefined
    if (node.animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const to = pill?.getBoundingClientRect()
      const from = node.getBoundingClientRect()
      const transform =
        to?.width && to.height
          ? `translate(${to.x + to.width / 2 - from.x - from.width / 2}px,${to.y + to.height / 2 - from.y - from.height / 2}px) scale(.1)`
          : 'none'
      flight = node.animate([{ opacity: 1 }, { opacity: 0, transform }], {
        duration: 340,
        fill: 'forwards',
        easing: 'ease-in-out'
      })
      await flight.finished.catch(() => {})
    }
    const saved = !quiet || (await setNoticesMuted(true))
    flight?.cancel()
    if (!saved) {
      setClosing(false)
      return
    }
    const ids = new Map(rows.map((r) => [r.key, r.requestId]))
    useCliInbox.setState((s) => ({
      announcements: s.announcements.filter((r) => ids.get(r.key) !== r.requestId)
    }))
    setClosing(false)
  }
  return (
    <Card
      ref={card}
      size="notice"
      className="relative ml-auto w-[332px] max-w-full"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented && !e.nativeEvent.isComposing) {
          e.stopPropagation()
          void close()
        }
      }}
    >
      <NoticeCloseButton
        label={t('agentCliUpdate.toastClose', 'Close')}
        onClick={() => void close()}
      />
      <Results rows={rows} />
      <footer className="flex items-center justify-between gap-2 rounded-b-[inherit] bg-foreground/[.032] px-3.5 py-[9px]">
        <label className="flex items-center gap-1.5 text-xs text-(--notice-muted-foreground)">
          <Checkbox size="sm" checked={quiet} onCheckedChange={(v) => setQuiet(v === true)} />
          {t('perfNotices.dontShowAgain', "Don't show again")}
        </label>
        <Button size="notice-done" disabled={closing} onClick={() => void close()}>
          {t('agentCliUpdate.done', 'Done')}
        </Button>
      </footer>
    </Card>
  )
}
