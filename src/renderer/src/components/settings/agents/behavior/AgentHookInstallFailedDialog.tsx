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
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { AgentHookInstallStatus } from '../../../../../../shared/agent-hook-listener/configuration/agent-hook-types'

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

// Some failed writes, such as a swallowed Codex write error, report no detail.
function agentHookFailureReason(status: AgentHookInstallStatus, t: Translate): string {
  return status.detail || t('auto.lib.rateLimits.errors.unknown', 'Unknown error')
}

/** Opened from a row's error box: the file to fix, and Try again for that agent alone, in the failed direction. */
export function AgentHookInstallFailedDialog({
  status,
  label,
  removing,
  onClose,
  onTryAgain
}: {
  status: AgentHookInstallStatus
  label: string
  removing: boolean
  onClose: () => void
  onTryAgain: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(false)
  const summary = (
    <>
      <span className="shrink-0 font-medium text-foreground">{label}</span>
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {status.failureKind === 'parse'
          ? t('agentHooks.syntaxErrorShort', 'Syntax error')
          : agentHookFailureReason(status, t)}
      </span>
    </>
  )
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader className="text-left">
          <DialogTitle>
            <span className="flex items-center gap-2">
              <CircleAlert className="size-4 shrink-0 text-destructive" />
              {agentHookFailedTitle(label, removing, t)}
            </span>
          </DialogTitle>
          <DialogDescription>
            {t('agentHooks.fixThenRetry', 'Fix the file, then try again.')}
          </DialogDescription>
        </DialogHeader>
        {/* Only a known file path has anything to disclose or copy. */}
        {status.configPath ? (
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
          <div className="flex min-w-0 items-start gap-1.5 text-sm text-muted-foreground">
            {summary}
          </div>
        )}
        <DialogFooter className="flex-row flex-wrap justify-end">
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
