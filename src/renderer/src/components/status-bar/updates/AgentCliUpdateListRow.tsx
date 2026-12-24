import { useEffect, useId, useRef, useState } from 'react'
import { Check, ChevronRight, ExternalLink, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { agentCliProductName } from '@/components/agent-cli-update/agent-cli-product-name'
import { agentCliManualUpdate } from '../../../../../shared/agent-launch/installation/agent-cli-update'
import { agentCliReleaseNotesUrl } from '../../../../../shared/agent-launch/installation/agent-cli-release-notes'
import type { AgentCliUpdateHostRow } from '../../../../../shared/agent-launch/installation/agent-cli-update-runs'
import {
  openAppHttpLink,
  openAppHttpLinkFromAnchor
} from '@/lib/browser/navigation/app-http-link-open'

const COPIED_RESET_MS = 2400

export const AGENT_CLI_UPDATE_ICON_BTN =
  'inline-flex shrink-0 cursor-pointer items-center justify-center text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none'

export type AgentCliUpdateRow = AgentCliUpdateHostRow & { hostKey: string }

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

export function AgentCliUpdateListRow({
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
  const releaseNotesUrl = agentCliReleaseNotesUrl(row.agent)
  const releaseNotesLabel = t('agentCliUpdate.releaseNotes', 'Release notes')
  const releaseNotesTitle = fullVersion
    ? t('agentCliUpdate.releaseNotesTitle', 'Release notes ({{versions}})', {
        versions: fullVersion
      })
    : releaseNotesLabel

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

  const message = manual && 'message' in manual ? manual.message : null
  const manualControl =
    manual && !('message' in manual) ? (
      <>
        {'url' in manual ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            aria-label={named(t('agentCliUpdate.openInstructions', 'Open update instructions'))}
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
          className={cn(AGENT_CLI_UPDATE_ICON_BTN, 'size-[22px] rounded-[5px]')}
          onClick={() => setExpanded((prev) => !prev)}
        >
          <ChevronRight
            className={cn('size-3 transition-transform', expanded && 'rotate-90 text-foreground')}
          />
        </button>
      </>
    ) : null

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
              {message ? null : (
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
              )}
            </>
          ) : (
            <>
              {compactVersion ? (
                <a
                  href={releaseNotesUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  dir="ltr"
                  aria-label={named(releaseNotesLabel)}
                  title={releaseNotesTitle}
                  onClick={openAppHttpLinkFromAnchor}
                  className="inline-flex shrink-0 items-center gap-0.5 rounded text-2xs whitespace-nowrap text-muted-foreground tabular-nums transition-colors hover:text-foreground hover:underline focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <span>{compactVersion}</span>
                  <ExternalLink className="size-2.5 shrink-0 opacity-70" aria-hidden="true" />
                </a>
              ) : null}
              {manualControl ??
                (message ? null : (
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
                ))}
            </>
          )}
        </span>
      </div>
      {message ? (
        <div className="ps-8 pe-2 pb-2 text-xs leading-[1.4] whitespace-pre-wrap break-words text-muted-foreground">
          {message}
        </div>
      ) : null}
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
