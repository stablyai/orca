import { useEffect, useState } from 'react'
import { ChevronRight, CircleAlert, Copy } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { TRAILING_ACTIONS_CLASS_NAMES } from '@/components/ui/sonner'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isAgentHookParseFailure } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  isAgentHookTarget,
  type AgentHookInstallStatus
} from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { recordAgentHookEnableResult } from './agent-hook-install-failures'

const MODAL = 'agent-hook-install-failed'

export const agentHookLabel = (agent: string): string => getAgentLabel(agent as TuiAgent)

export function agentHookFailedTitle(agent: string, t: Translate = translate): string {
  return t('agentHooks.installFailedTitle', 'Couldn’t install CLI hooks for {{agent}}', {
    agent: agentHookLabel(agent)
  })
}

export function agentHookFailureLine(status: AgentHookInstallStatus, t: Translate = translate) {
  return isAgentHookParseFailure(status)
    ? t('agentHooks.syntaxErrorLine', 'Its settings file has a syntax error.')
    : (status.detail ?? '')
}

export function openAgentHookInstallFailure(status: AgentHookInstallStatus): void {
  appStoreActions.openModal(MODAL, { status })
}

export function retryAgentHookInstall(agent: string): void {
  void window.api.settings.setAgentHookEnabled?.({ agent, enabled: true }).catch(() => {})
}

function showFailureToast(status: AgentHookInstallStatus): void {
  toast.error(agentHookFailedTitle(status.agent), {
    id: `${MODAL}:${status.agent}`,
    description: agentHookFailureLine(status),
    icon: <CircleAlert className="size-4 text-destructive" />,
    duration: Infinity,
    classNames: TRAILING_ACTIONS_CLASS_NAMES,
    cancel: {
      label: translate('agentHooks.details', 'Details'),
      onClick: () => openAgentHookInstallFailure(status)
    },
    action: {
      label: translate('agentHooks.tryAgain', 'Try again'),
      onClick: () => retryAgentHookInstall(status.agent)
    }
  })
}

/** Root-mounted: records every window's hook results and shows the initiating window its toast. */
export function AgentHookInstallResultHost(): React.JSX.Element | null {
  const open = useAppStoreKey('activeModal', (activeModal) => activeModal === MODAL)
  useEffect(
    () =>
      window.api.settings.onAgentHookEnableResult?.((result) => {
        recordAgentHookEnableResult(result)
        if (!result.initiatedHere) {
          return
        }
        for (const agent of result.agents) {
          const failure = result.failures.find((status) => status.agent === agent)
          if (failure) {
            showFailureToast(failure)
          } else {
            toast.success(
              result.enabled
                ? translate('agentHooks.enabledFor', 'Enabled CLI hooks for {{agent}}', {
                    agent: agentHookLabel(agent)
                  })
                : translate('agentHooks.disabledFor', 'Disabled CLI hooks for {{agent}}', {
                    agent: agentHookLabel(agent)
                  })
            )
          }
        }
      }),
    []
  )
  return open ? <AgentHookInstallFailedDialog /> : null
}

function readStatus(data: Record<string, unknown>): AgentHookInstallStatus | null {
  const status: unknown = data.status
  return status !== null &&
    typeof status === 'object' &&
    isAgentHookTarget(Reflect.get(status, 'agent'))
    ? (status as AgentHookInstallStatus)
    : null
}

function AgentHookInstallFailedDialog(): React.JSX.Element | null {
  const t = useTranslate()
  const modalData = useAppStoreKey('modalData')
  const [status] = useState(() => readStatus(modalData))
  const [expanded, setExpanded] = useState(false)
  if (!status) {
    return null
  }
  const close = appStoreActions.closeModal
  return (
    <Dialog open onOpenChange={(next) => !next && close()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CircleAlert className="size-4 shrink-0 text-destructive" />
            {agentHookFailedTitle(status.agent, t)}
          </DialogTitle>
          <DialogDescription>
            {t('agentHooks.fixThenRetry', 'Fix the file, then try again.')}
          </DialogDescription>
        </DialogHeader>
        <div className="min-w-0">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
            className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-sm text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <span className="shrink-0 font-medium text-foreground">
              {agentHookLabel(status.agent)}
            </span>
            <span className="truncate">
              {isAgentHookParseFailure(status)
                ? t('agentHooks.syntaxErrorShort', 'Syntax error')
                : status.detail}
            </span>
            <ChevronRight
              aria-hidden
              className={cn(
                'size-3.5 shrink-0 transition-transform motion-reduce:transition-none',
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
                variant="ghost"
                size="icon-xs"
                aria-label={t('agentHooks.copyPath', 'Copy path')}
                className="absolute top-1.5 right-1.5 text-muted-foreground"
                onClick={() => void window.api.ui.writeClipboardText(status.configPath)}
              >
                <Copy />
              </Button>
            </div>
          ) : null}
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={close}>
            {t('common.close', 'Close')}
          </Button>
          <Button
            type="button"
            onClick={() => {
              close()
              retryAgentHookInstall(status.agent)
            }}
          >
            {t('agentHooks.tryAgain', 'Try again')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
