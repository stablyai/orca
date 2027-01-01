import { useId, useState } from 'react'
import {
  AlertCircle,
  ChevronRight,
  Clock3,
  Loader2,
  Minus,
  Network,
  RotateCw,
  ShieldAlert,
  X
} from 'lucide-react'
import type { UpdateInstallBlocker } from '#shared/updater/update-status-types'
import { Button } from '../../ui/button'
import { Collapse } from '../../ui/collapse'
import { useTranslate } from '@/i18n/use-translate'

type UpdateErrorCardAction = {
  label: string
  pendingLabel?: string
  isPending?: boolean
  onClick: () => void
}

export type UpdateErrorCardModel = {
  variant?: 'default' | 'http1Compatibility' | 'security' | 'waiting'
  blockers?: UpdateInstallBlocker[]
  deferLabel?: string
  /** 'minimize' for retained/waiting updates with a status-bar entry; 'dismiss' clears errors. */
  closeKind?: 'minimize' | 'dismiss' | 'none'
  /** Label-width actions aligned to the end, with the defer action before the primary. */
  compactActions?: boolean
  title: string
  summary: string
  /** Optional guidance box between the summary and the raw error output. */
  explainer?: string
  /** Raw error text, shown only when the user expands "Show details". */
  detail?: string
  releaseUrl?: string
  /** Overrides the secondary button label (defaults to "Download Manually"). */
  manualLabel?: string
  primaryAction?: UpdateErrorCardAction
  /** Short line under the actions — a copy confirmation or a recoverable action failure. */
  footnote?: { text: string; tone?: 'muted' | 'destructive' }
}

function ActionButton({
  action,
  variant,
  leadingIcon
}: {
  action: UpdateErrorCardAction
  variant: 'default' | 'outline'
  leadingIcon?: React.ReactNode
}) {
  return (
    <Button
      variant={variant}
      size="sm"
      onClick={action.onClick}
      // Keep pressed actions focused while pending; aria-disabled and handler guards replace native disabled.
      aria-disabled={action.isPending}
      // Explicitly dim aria-disabled because ui/button styles only native disabled.
      className="flex-1 gap-1.5 aria-disabled:cursor-default aria-disabled:opacity-50"
    >
      {action.isPending ? <Loader2 className="size-3.5 animate-spin" /> : leadingIcon}
      {action.isPending && action.pendingLabel ? action.pendingLabel : action.label}
    </Button>
  )
}

export function UpdateErrorCardContent({
  variant = 'default',
  blockers,
  deferLabel,
  closeKind = 'dismiss',
  compactActions = false,
  title,
  summary,
  explainer,
  detail,
  releaseUrl,
  manualLabel,
  primaryAction,
  footnote,
  onClose
}: UpdateErrorCardModel & { onClose: () => void }) {
  const t = useTranslate()
  // Lead with the summary; raw diagnostics stay collapsed.
  const [showDetails, setShowDetails] = useState(false)
  const detailId = useId()
  const deferButton = deferLabel ? (
    <Button variant="outline" size="sm" onClick={onClose} className="flex-1">
      {deferLabel}
    </Button>
  ) : null
  const hasActions = Boolean(primaryAction || deferLabel || releaseUrl)
  const hasFooter = Boolean(hasActions || footnote)
  const isCompatibility = variant === 'http1Compatibility'
  const isSecurity = variant === 'security'
  const Icon = isCompatibility
    ? Network
    : isSecurity
      ? ShieldAlert
      : variant === 'waiting'
        ? Clock3
        : AlertCircle
  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex items-start gap-3">
        <div
          className={`mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-md border bg-muted/50 ${
            isSecurity
              ? 'border-destructive/30 text-destructive'
              : 'border-border text-muted-foreground'
          }`}
        >
          <Icon className="size-4" />
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <h3 className="text-sm font-semibold">{title}</h3>
          <p className="text-sm leading-relaxed text-muted-foreground">{summary}</p>
        </div>
        {closeKind !== 'none' ? (
          <Button
            variant="ghost"
            size="icon"
            className="shrink-0 min-w-[44px] min-h-[44px] -m-2"
            onClick={onClose}
            aria-label={
              closeKind === 'dismiss'
                ? t('auto.components.UpdateCard.a726967bd3', 'Dismiss')
                : t('auto.components.UpdateCard.8acbdd3961', 'Minimize to status bar')
            }
          >
            {closeKind === 'dismiss' ? <X className="size-3.5" /> : <Minus className="size-3.5" />}
          </Button>
        ) : null}
      </div>

      {explainer ? (
        <div className="rounded-md border border-border/70 bg-muted/30 px-3 py-2">
          <p className="text-xs leading-relaxed text-muted-foreground">{explainer}</p>
        </div>
      ) : null}

      {blockers && blockers.length > 0 && (
        <ul
          aria-label={t('updates.installBlock.instancesLabel', 'Instances using Orca')}
          className="space-y-2"
        >
          {blockers.map(({ pid, kind }) => (
            <li key={pid} className="flex items-center justify-between gap-3 text-xs">
              <span>
                {kind === 'browser'
                  ? t('updates.installBlock.browserLabel', 'Background browser')
                  : kind === 'server'
                    ? t('updates.installBlock.serverLabel', 'Background server')
                    : kind === 'window'
                      ? t('updates.installBlock.windowLabel', 'Other Orca window')
                      : t('updates.installBlock.instanceLabel', 'Other Orca instance')}
              </span>
              <span className="font-mono text-muted-foreground">
                {t('updates.installBlock.processId', 'PID {{pid}}', { pid })}
              </span>
            </li>
          ))}
        </ul>
      )}

      {/* Keep raw diagnostics behind disclosure so the summary leads. */}
      {detail ? (
        <div className="flex flex-col">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="-ml-2 self-start text-muted-foreground hover:text-foreground"
            onClick={() => setShowDetails((prev) => !prev)}
            aria-expanded={showDetails}
            aria-controls={detailId}
          >
            {showDetails
              ? t('auto.components.UpdateCard.5194358929', 'Hide details')
              : t('auto.components.UpdateCard.8bc9e17d8f', 'Show details')}
            <ChevronRight
              className={`size-3.5 transition-transform motion-reduce:transition-none ${showDetails ? 'rotate-90' : ''}`}
            />
          </Button>
          <Collapse open={showDetails} id={detailId}>
            <div className="pt-2">
              <div className="rounded-md bg-muted/40 px-3 py-2">
                <p className="mb-1 text-[11px] font-medium uppercase text-muted-foreground">
                  {t('auto.components.UpdateCard.3553a8672f', 'Details')}
                </p>
                <p className="scrollbar-sleek max-h-20 overflow-auto break-words font-mono text-xs leading-relaxed text-muted-foreground">
                  {detail}
                </p>
              </div>
            </div>
          </Collapse>
        </div>
      ) : null}

      <div className={hasFooter ? 'flex flex-col' : 'hidden'}>
        {hasActions ? (
          <div className={compactActions ? 'flex justify-end gap-2 *:flex-none' : 'flex gap-2'}>
            {compactActions && deferButton}
            {primaryAction && (
              <ActionButton
                action={primaryAction}
                variant="default"
                leadingIcon={isCompatibility ? <RotateCw className="size-3.5" /> : undefined}
              />
            )}
            {!compactActions && deferButton}
            {releaseUrl && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  void window.api.shell.openUrl(releaseUrl).catch((error) => {
                    console.error('[updates] failed to open the release page:', error)
                  })
                }}
                className="flex-1"
              >
                {manualLabel ?? t('auto.components.UpdateCard.47126bcf57', 'Download Manually')}
              </Button>
            )}
          </div>
        ) : null}
        <Collapse open={Boolean(footnote)}>
          {footnote ? (
            <p
              className={`${hasActions ? 'pt-2 ' : ''}text-xs leading-relaxed ${
                footnote.tone === 'destructive' ? 'text-destructive' : 'text-muted-foreground'
              }`}
            >
              {footnote.text}
            </p>
          ) : null}
        </Collapse>
      </div>
    </div>
  )
}
