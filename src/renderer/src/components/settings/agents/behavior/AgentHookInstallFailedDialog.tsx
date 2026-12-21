import { useState } from 'react'
import { ChevronRight, CircleAlert, Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { getIntlLocaleForCopy } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { cn } from '@/lib/class-names'
import type { AgentHookRowState } from '../../../../../../preload/api/preferences/settings-api'
import type { AgentHookInstallStatus } from '../../../../../../shared/agent-hook-listener/configuration/agent-hook-types'

/** Up to three agent names joined in the copy's language. */
export function joinAgentLabels(statuses: readonly AgentHookInstallStatus[], key: string): string {
  return new Intl.ListFormat(getIntlLocaleForCopy(key), { type: 'conjunction' }).format(
    statuses.map((status) => getAgentLabel(status.agent))
  )
}

export function agentHookInstallFailedTitle(
  statuses: readonly AgentHookInstallStatus[],
  t: Translate
): string {
  return statuses.length > 3
    ? t('agentHooks.installFailedTitleCount', 'Couldn’t install CLI hooks for {{n}} agents', {
        n: statuses.length
      })
    : agentHookFailedTitle(joinAgentLabels(statuses, 'agentHooks.installFailedTitle'), false, t)
}

export function agentHookFailedTitle(label: string, removing: boolean, t: Translate): string {
  return removing
    ? t('agentHooks.removeFailedTitle', 'Couldn’t remove CLI hooks for {{agent}}', { agent: label })
    : t('agentHooks.installFailedTitle', 'Couldn’t install CLI hooks for {{agent}}', {
        agent: label
      })
}

export function agentHookFailureLine(status: AgentHookInstallStatus, t: Translate): string {
  return status.failureKind === 'parse'
    ? t('agentHooks.syntaxErrorLine', 'Its settings file has a syntax error.')
    : agentHookFailureReason(status, t)
}

/** The files to fix when every failure is a confirmed syntax error with a known path; otherwise null. */
export function agentHookSyntaxErrorPaths(
  statuses: readonly AgentHookInstallStatus[]
): string[] | null {
  return statuses.every((status) => status.failureKind === 'parse' && status.configPath)
    ? statuses.map((status) => status.configPath)
    : null
}

/** A failed install is obsolete once every failed agent reads back installed with no recorded failure. */
export function isAgentHookInstallFailureResolved(
  statuses: readonly AgentHookInstallStatus[],
  rows: readonly AgentHookRowState[]
): boolean {
  return statuses.every(({ agent }) =>
    rows.some((row) => row.agent === agent && row.present !== false && !row.failure)
  )
}

// Some failed writes, such as a swallowed Codex write error, report no detail.
function agentHookFailureReason(status: AgentHookInstallStatus, t: Translate): string {
  return status.detail || t('auto.lib.rateLimits.errors.unknown', 'Unknown error')
}

/** The files to fix, and Try again for those agents alone, in the failed direction. */
export function AgentHookInstallFailedDialog({
  statuses,
  title,
  onClose,
  onTryAgain
}: {
  statuses: readonly AgentHookInstallStatus[]
  title: string
  onClose: () => void
  onTryAgain: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <CircleAlert className="size-4 shrink-0 text-destructive" />
              {title}
            </span>
          </DialogTitle>
          <DialogDescription>
            {statuses.length > 1
              ? t('agentHooks.fixFilesThenRetry', 'Fix the files, then try again.')
              : t('agentHooks.fixThenRetry', 'Fix the file, then try again.')}
          </DialogDescription>
        </DialogHeader>
        {statuses.map((status) => (
          <FailedFile key={status.agent} status={status} />
        ))}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            {t('common.close', 'Close')}
          </Button>
          <Button
            type="button"
            onClick={() => {
              onClose()
              onTryAgain()
            }}
          >
            {t('agentHooks.tryAgain', 'Try again')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function FailedFile({ status }: { status: AgentHookInstallStatus }): React.JSX.Element {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(false)
  const summary = (
    <>
      <span className="shrink-0 font-medium text-foreground">{getAgentLabel(status.agent)}</span>
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {status.failureKind === 'parse'
          ? t('agentHooks.syntaxErrorShort', 'Syntax error')
          : agentHookFailureReason(status, t)}
      </span>
    </>
  )
  // Only a known file path has anything to disclose or copy.
  return status.configPath ? (
    <div className="min-w-0">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className="inline-flex max-w-full min-w-0 items-start gap-1.5 rounded-sm text-left text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        {summary}
        <ChevronRight
          aria-hidden
          className={cn(
            'mt-[3px] size-3.5 shrink-0 transition-transform motion-reduce:transition-none',
            expanded && 'rotate-90'
          )}
        />
      </button>
      {expanded ? (
        <div className="relative mt-2 rounded-lg border border-input bg-muted/25 py-2 pr-9 pl-3">
          <pre className="font-mono text-xs leading-[18px] break-all whitespace-pre-wrap text-muted-foreground">
            {status.configPath}
          </pre>
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            aria-label={t('agentHooks.copyPath', 'Copy path')}
            className="absolute top-1.5 right-1.5"
            onClick={() => void window.api.ui.writeClipboardText(status.configPath)}
          >
            <Copy />
          </Button>
        </div>
      ) : null}
    </div>
  ) : (
    <div className="flex min-w-0 items-start gap-1.5 text-sm text-muted-foreground">{summary}</div>
  )
}
