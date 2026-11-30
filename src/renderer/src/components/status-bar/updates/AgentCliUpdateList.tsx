import { useEffect, useId, useRef, useState } from 'react'
import { Check, ChevronRight, ExternalLink, Loader2, X } from 'lucide-react'
import { toast } from 'sonner'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store/index'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { agentCliProductName } from '@/components/agent-cli-update/agent-cli-product-name'
import { agentCliUpdateHostTarget } from '@/store/slices/runtime-host-updates/agent-cli-updates'
import { agentCliManualUpdate } from '../../../../../shared/agent-launch/installation/agent-cli-update'
import {
  agentCliUpdateHostRows,
  agentCliUpdateStartable,
  type AgentCliUpdateHost,
  type AgentCliUpdateHostRow
} from '../../../../../shared/agent-launch/installation/agent-cli-update-runs'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

const COPIED_RESET_MS = 2400
const ICON_BTN =
  'inline-flex shrink-0 cursor-pointer items-center justify-center text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none'

export type AgentCliUpdateRow = AgentCliUpdateHostRow & { hostKey: string }

export function agentCliUpdateRows(hostKey: string, host: AgentCliUpdateHost): AgentCliUpdateRow[] {
  return agentCliUpdateHostRows(host).map((row) => ({ hostKey, ...row }))
}

export type AgentCliUpdateGroup = {
  hostKey: string
  /** Null when every row is on this computer and no other host is added, so no host heading is needed. */
  label: string | null
  rows: readonly AgentCliUpdateRow[]
}

export function runAgentCliUpdateRow(row: AgentCliUpdateRow): void {
  void useAppStore.getState().runAgentCliUpdate(agentCliUpdateHostTarget(row.hostKey), row.agent)
}

export function copyAgentCliUpdateCommand(
  command: string,
  t: Translate,
  { announce = true }: { announce?: boolean } = {}
): Promise<boolean> {
  return window.api.ui.writeClipboardText(command).then(
    () => {
      if (announce) {
        toast.success(t('agentCliUpdate.commandCopied', 'Command copied'))
      }
      return true
    },
    () => {
      toast.error(t('agentCliUpdate.commandNotCopied', 'Could not copy the command'))
      return false
    }
  )
}

function AgentCliUpdateListRow({
  row,
  hostLabel,
  onUpdate
}: {
  row: AgentCliUpdateRow
  hostLabel: string | null
  onUpdate: (row: AgentCliUpdateRow) => void
}): React.JSX.Element {
  const t = useTranslate()
  const drawerId = useId()
  const [expanded, setExpanded] = useState(false)
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
    },
    []
  )

  const { update, run } = row
  const manual = update ? agentCliManualUpdate(update) : null
  const product = agentCliProductName(row.agent, t, 'short')
  const target = hostLabel
    ? t('agentCliUpdate.cliOnHost', '{{cli}} on {{host}}', { cli: product, host: hostLabel })
    : product
  const named = (label: string): string =>
    t('statusBar.attention.actionFor', '{{action}}, {{name}}', { action: label, name: target })

  const retryLabel = t('common.retry', 'Retry')
  const updateLabel = t('agentCliUpdate.update', 'Update')
  const copyLabel = t('agentCliUpdate.copyCommand', 'Copy')
  const copiedLabel = t('agentCliUpdate.copied', 'Copied')
  const failedLabel = t('agentCliUpdate.failedStatus', 'Failed')
  const fullVersion = update
    ? t('agentCliUpdate.versions', '{{installed}} → {{latest}}', {
        installed: update.installedVersion,
        latest: update.latestVersion
      })
    : null
  const compactVersion = update ? `→ ${update.latestVersion}` : null

  const onCopy = () => {
    if (!manual || !('command' in manual)) {
      return
    }
    void copyAgentCliUpdateCommand(manual.command, t, { announce: false }).then((ok) => {
      if (!ok) {
        return
      }
      setCopied(true)
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false)
        copyTimerRef.current = null
      }, COPIED_RESET_MS)
    })
  }

  const disclosureLabel =
    manual && 'url' in manual
      ? expanded
        ? t('agentCliUpdate.hideInstructions', 'Hide instructions')
        : t('agentCliUpdate.showInstructions', 'Show instructions')
      : expanded
        ? t('agentCliUpdate.hideCommand', 'Hide command')
        : t('agentCliUpdate.showCommand', 'Show command')

  return (
    <div className="rounded-[7px] transition-colors hover:bg-accent/50">
      <div className="flex h-9 items-center gap-2 px-2">
        <span className="inline-flex size-4 shrink-0 items-center justify-center">
          <AgentIcon agent={row.agent} size={14} />
        </span>
        <span title={product} className="min-w-0 flex-1 truncate text-[13px] text-foreground">
          {product}
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          {run?.phase === 'queued' ? (
            <span className="text-2xs whitespace-nowrap text-muted-foreground">
              {t('agentCliUpdate.queued', 'Queued')}
            </span>
          ) : run?.phase === 'running' ? (
            <span className="inline-flex items-center gap-1.5 text-2xs whitespace-nowrap text-muted-foreground">
              {t('agentCliUpdate.updating', 'Updating…')}
              <Loader2 className="size-3 animate-spin motion-reduce:animate-none" />
            </span>
          ) : run?.phase === 'failed' ? (
            <>
              <button
                type="button"
                aria-expanded={expanded}
                aria-controls={drawerId}
                aria-label={named(failedLabel)}
                title={t('agentCliUpdate.showErrorDetails', 'Show error details')}
                className="cursor-pointer rounded text-2xs whitespace-nowrap text-destructive hover:underline focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
                onClick={() => setExpanded((prev) => !prev)}
              >
                {failedLabel}
              </button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                aria-label={named(retryLabel)}
                data-attention-row-action=""
                onClick={() => {
                  setExpanded(false)
                  onUpdate(row)
                }}
              >
                {retryLabel}
              </Button>
            </>
          ) : (
            <>
              {compactVersion ? (
                <span
                  dir="ltr"
                  title={fullVersion ?? undefined}
                  className="shrink-0 text-2xs whitespace-nowrap text-muted-foreground tabular-nums"
                >
                  {compactVersion}
                </span>
              ) : null}
              {manual && 'message' in manual ? (
                <span className="text-xs text-muted-foreground">{manual.message}</span>
              ) : manual ? (
                <>
                  {'url' in manual ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      aria-label={named(
                        t('agentCliUpdate.openInstructions', 'Open update instructions')
                      )}
                      data-attention-row-action=""
                      onClick={(event) => openAppHttpLink(manual.url, { event })}
                    >
                      <ExternalLink className="size-3" />
                      {t('agentCliUpdate.open', 'Open')}
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      aria-label={named(copied ? copiedLabel : copyLabel)}
                      title={manual.command}
                      data-attention-row-action=""
                      onClick={onCopy}
                    >
                      {copied ? <Check className="size-3 text-status-success" /> : null}
                      {copied ? copiedLabel : copyLabel}
                    </Button>
                  )}
                  <button
                    type="button"
                    aria-expanded={expanded}
                    aria-controls={drawerId}
                    aria-label={named(disclosureLabel)}
                    title={disclosureLabel}
                    className={cn(ICON_BTN, 'size-[22px] rounded-[5px]')}
                    onClick={() => setExpanded((prev) => !prev)}
                  >
                    <ChevronRight
                      className={cn(
                        'size-3 transition-transform',
                        expanded && 'rotate-90 text-foreground'
                      )}
                    />
                  </button>
                </>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  aria-label={named(updateLabel)}
                  data-attention-row-action=""
                  onClick={() => onUpdate(row)}
                >
                  {updateLabel}
                </Button>
              )}
            </>
          )}
        </span>
      </div>
      {expanded && run?.phase === 'failed' ? (
        <div id={drawerId} className="ps-8 pe-2 pb-2">
          <pre className="m-0 max-h-40 overflow-y-auto rounded-md bg-destructive/10 px-2 py-1.5 font-mono text-2xs leading-[1.4] whitespace-pre-wrap break-words text-destructive scrollbar-sleek">
            {run.output.trim() || t('agentCliUpdate.updateFailedFallback', 'Update failed.')}
          </pre>
        </div>
      ) : expanded && manual && !('message' in manual) && !run ? (
        <div id={drawerId} className="ps-8 pe-2 pb-2">
          <div className="mb-1 text-[10.5px] text-muted-foreground">
            {'url' in manual
              ? t('agentCliUpdate.updateInstructions', 'Update instructions:')
              : fullVersion
                ? t('agentCliUpdate.runInTerminalWithVersion', 'Run in terminal ({{versions}})', {
                    versions: fullVersion
                  })
                : t('agentCliUpdate.runInTerminal', 'Run in terminal')}
          </div>
          <pre className="m-0 rounded-md bg-muted/60 px-2 py-1.5 font-mono text-2xs leading-[1.45] whitespace-pre-wrap break-all text-foreground">
            {'url' in manual ? manual.url : manual.command}
          </pre>
        </div>
      ) : null}
    </div>
  )
}

/** The status bar popover's CLI updates body: anchored header, bounded scroll list, and batch footer. */
export function AgentCliUpdateList({
  groups,
  onUpdate,
  onUpdateAll,
  onRetryFailed,
  onDismiss
}: {
  groups: readonly AgentCliUpdateGroup[]
  onUpdate: (row: AgentCliUpdateRow) => void
  onUpdateAll: () => void
  onRetryFailed?: () => void
  onDismiss?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const nonEmptyGroups = groups.filter((group) => group.rows.length > 0)
  const rows = nonEmptyGroups.flatMap((group) => group.rows)
  const multiHost = nonEmptyGroups.length > 1
  const thisComputer = t('agentCliUpdate.thisComputer', 'This computer')
  const subtitle =
    rows.length === 0
      ? thisComputer
      : multiHost
        ? t('agentCliUpdate.machinesCount', '{{count}} machines', {
            count: nonEmptyGroups.length,
            defaultValue_one: '{{count}} machine'
          })
        : (nonEmptyGroups[0]?.label ?? thisComputer)

  const failed = rows.filter((row) => row.run?.phase === 'failed')
  const startable = rows.filter(
    (row) => agentCliUpdateStartable(row) && row.run?.phase !== 'failed'
  )
  const showFooter = startable.length > 1 || failed.length > 1

  return (
    <div className="flex flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 pt-3 pe-3 pb-2 ps-3.5">
        <div className="flex min-w-0 items-baseline gap-1.5">
          <span className="text-[13px] font-semibold tracking-[-0.01em] whitespace-nowrap text-foreground">
            {t('agentCliUpdate.popoverTitle', 'CLI updates')}
          </span>
          <span title={subtitle} className="truncate text-2xs text-muted-foreground">
            {subtitle}
          </span>
        </div>
        {onDismiss ? (
          <button
            type="button"
            aria-label={t('agentCliUpdate.dismiss', 'Dismiss')}
            title={t('agentCliUpdate.dismissShortcut', 'Dismiss (Esc)')}
            className={cn(ICON_BTN, 'size-6 rounded-md')}
            onClick={onDismiss}
          >
            <X className="size-3.5" />
          </button>
        ) : null}
      </div>

      {rows.length === 0 ? (
        <div className="flex items-center gap-2 pt-1.5 pe-3 pb-3 ps-3.5">
          <span className="inline-flex size-4 shrink-0 items-center justify-center text-status-success">
            <Check className="size-3.5" />
          </span>
          <span className="text-[12.5px] text-muted-foreground">
            {t('agentCliUpdate.allUpToDate', 'All CLIs up to date')}
          </span>
        </div>
      ) : (
        <>
          <div className="max-h-[min(312px,50vh)] overflow-y-auto px-1.5 pt-0.5 pb-2.5 scrollbar-sleek">
            {nonEmptyGroups.map((group, groupIndex) => {
              const hostHeading = group.label ?? thisComputer
              return (
                <div key={group.hostKey}>
                  {multiHost ? (
                    <div
                      title={hostHeading}
                      className={cn(
                        'truncate px-2 pb-1 text-[10.5px] font-medium text-muted-foreground',
                        groupIndex === 0 ? 'pt-0.5' : 'pt-2.5'
                      )}
                    >
                      {hostHeading}
                    </div>
                  ) : null}
                  {group.rows.map((row) => (
                    <AgentCliUpdateListRow
                      key={`${group.hostKey}:${row.agent}`}
                      row={row}
                      hostLabel={group.label}
                      onUpdate={onUpdate}
                    />
                  ))}
                </div>
              )
            })}
          </div>

          {showFooter ? (
            <div className="flex shrink-0 items-center justify-end gap-2 px-3 pt-1.5 pb-2.5">
              {onDismiss ? (
                <Button type="button" variant="ghost-muted" size="xs" onClick={onDismiss}>
                  {t('agentCliUpdate.dismiss', 'Dismiss')}
                </Button>
              ) : null}
              {failed.length > 1 ? (
                <Button
                  type="button"
                  variant={startable.length > 1 ? 'outline' : 'default'}
                  size="xs"
                  data-attention-row-action=""
                  onClick={() => (onRetryFailed ? onRetryFailed() : failed.forEach(onUpdate))}
                >
                  {t('agentCliUpdate.retryFailedCount', 'Retry failed ({{count}})', {
                    count: failed.length
                  })}
                </Button>
              ) : null}
              {startable.length > 1 ? (
                <Button
                  type="button"
                  variant="default"
                  size="xs"
                  data-attention-row-action=""
                  onClick={onUpdateAll}
                >
                  {t('agentCliUpdate.updateAllCount', 'Update all ({{count}})', {
                    count: startable.length
                  })}
                </Button>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </div>
  )
}
