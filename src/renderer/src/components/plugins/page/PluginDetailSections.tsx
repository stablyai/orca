import { AlertTriangle, Check, Loader2, ShieldCheck } from 'lucide-react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import type { PluginTrust } from '@/store/plugins/installation/plugin-access-profile'
import { pluginTrustWarnings } from '@/store/plugins/installation/plugin-consent-copy'
import { Button } from '../../ui/button'
import { Collapse } from '../../ui/collapse'
import {
  pluginCapabilityDescription,
  shownPluginCapabilities
} from '../presentation/plugin-capability-presentation'
import type { PluginLogsState } from '../state/use-plugin-logs'

export function DetailSection({
  title,
  count,
  className,
  children
}: {
  title: string
  count?: string
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section className={cn('mt-6', className)}>
      <h3 className="mb-2 flex items-baseline gap-2 px-0.5 text-2xs font-semibold tracking-[0.05em] text-muted-foreground uppercase">
        {title}
        {count ? <span className="font-normal tracking-normal normal-case">{count}</span> : null}
      </h3>
      <div className="overflow-hidden rounded-xl border border-border/50 bg-card/50 shadow-xs">
        {children}
      </div>
    </section>
  )
}

export function DetailRow({
  icon,
  title,
  detail,
  detailTone = 'default',
  trailing,
  wrap = false
}: {
  icon: React.ReactNode
  title: string
  detail?: React.ReactNode
  detailTone?: 'default' | 'warning' | 'destructive'
  trailing?: React.ReactNode
  /** Sentences, such as a trust warning, wrap instead of truncating. */
  wrap?: boolean
}): React.JSX.Element {
  return (
    <div className="flex min-h-10 items-center gap-3 border-t border-border px-3.5 py-2 text-sm first:border-t-0">
      <span className="shrink-0 text-muted-foreground [&_svg]:size-4" aria-hidden="true">
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <p
          data-wrap={wrap}
          className="truncate data-[wrap=true]:whitespace-normal data-[wrap=true]:break-words"
        >
          {title}
        </p>
        {detail ? (
          <p
            data-tone={detailTone}
            className="mt-px text-xs text-muted-foreground data-[tone=destructive]:text-destructive data-[tone=warning]:text-status-warning-text"
          >
            {detail}
          </p>
        ) : null}
      </div>
      {trailing ? <div className="shrink-0">{trailing}</div> : null}
    </div>
  )
}

/** What the plugin can reach, in the consent's words. */
export function PluginAccessSection({
  capabilities: requested,
  trust
}: {
  capabilities: readonly { kind: string; description: string }[]
  /** Null while unknown; never guessed from contributions alone. */
  trust: PluginTrust | null
}): React.JSX.Element {
  const t = useTranslate()
  const capabilities = shownPluginCapabilities(requested, trust)
  // Why "own files" only then: a panel bounded by no capabilities is sandboxed; anything that
  // runs instructions or a worker reaches further, whatever it asks for.
  const ownFilesOnly =
    trust !== null && !trust.worker && !trust.declarative && capabilities.length === 0
  const resolvedRows =
    trust !== null && !ownFilesOnly
      ? [
          ...(trust.worker || trust.declarative
            ? pluginTrustWarnings(trust, t).map((warning) => (
                <DetailRow key={warning} icon={<AlertTriangle />} wrap title={warning} />
              ))
            : []),
          ...capabilities.map((capability) => (
            <DetailRow
              key={capability.description}
              icon={<Check />}
              wrap
              title={pluginCapabilityDescription(capability.kind, capability.description, t)}
            />
          ))
        ]
      : []
  return (
    <DetailSection title={t('auto.components.settings.PluginDetailSections.access', 'Can access')}>
      {trust === null ? (
        <DetailRow
          icon={<Loader2 className="animate-spin" />}
          title={t(
            'auto.components.settings.PluginDetailSections.accessLoading',
            'Reading the plugin…'
          )}
        />
      ) : ownFilesOnly ? (
        <DetailRow
          icon={<ShieldCheck />}
          title={t(
            'auto.components.settings.PluginDetailSections.noAccessReach',
            'Nothing outside its own files'
          )}
        />
      ) : (
        (resolvedRows[0] ?? null)
      )}
      <Collapse open={resolvedRows.length > 1}>
        <div className="border-t border-border">{resolvedRows.slice(1)}</div>
      </Collapse>
    </DetailSection>
  )
}

export function PluginLogsSection({
  state
}: {
  state: PluginLogsState | undefined
}): React.JSX.Element {
  const intlLocale = useIntlLocale()
  const t = useTranslate()
  const lines = state?.lines ?? []
  const text = lines
    .map(
      (entry) =>
        `${new Date(entry.ts).toLocaleTimeString(intlLocale)} ${entry.level.padEnd(5)} ${entry.line}`
    )
    .join('\n')
  return (
    <DetailSection
      title={t('auto.components.settings.PluginDetailSections.logs', 'Logs')}
      count={
        state?.lines
          ? t('auto.components.settings.PluginSettingsRow.logCount', 'Last {{value0}} lines', {
              value0: lines.length
            })
          : undefined
      }
    >
      {state?.loading ? (
        <div className="flex min-h-44 flex-col justify-between bg-muted/40 px-3.5 py-3">
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            {t('auto.components.settings.PluginSettingsRow.loadingLogs', 'Loading logs…')}
          </p>
          <div aria-hidden="true" className="mt-3 space-y-2">
            <div className="h-3 w-3/4 rounded bg-muted" />
            <div className="h-3 w-2/3 rounded bg-muted" />
            <div className="h-3 w-5/6 rounded bg-muted" />
            <div className="h-3 w-1/2 rounded bg-muted" />
          </div>
        </div>
      ) : state?.error ? (
        <p className="px-3.5 py-3 text-xs text-destructive">{state.error}</p>
      ) : (
        <>
          <pre
            tabIndex={0}
            className="scrollbar-sleek min-h-44 max-h-44 overflow-auto bg-muted/40 px-3.5 py-2.5 font-mono text-2xs leading-5"
          >
            {text || t('auto.components.settings.PluginSettingsRow.noLogs', 'No logs yet')}
          </pre>
          <Collapse open={Boolean(text)}>
            <div className="flex justify-end border-t border-border px-2 py-1">
              <Button
                variant="ghost"
                size="xs"
                onClick={() =>
                  void copyClipboardText({
                    text,
                    failureMessage: t('browser.grabToast.copyFailed', "Couldn't copy")
                  })
                }
              >
                {t('auto.components.settings.PluginDetailSections.copyLogs', 'Copy')}
              </Button>
            </div>
          </Collapse>
        </>
      )}
    </DetailSection>
  )
}
