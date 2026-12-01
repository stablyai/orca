import type { ReactNode } from 'react'
import { CircleAlert, CircleCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { Translate } from '@/i18n/use-translate'
import type { AgentHookTarget } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { formatAgentProductName } from '../../../../shared/agent-status/presentation/agent-type-label'

export type AgentHookConsentResultView =
  | { kind: 'done'; agents: AgentHookTarget[]; waiting: boolean }
  | { kind: 'failed'; agent: AgentHookTarget; detail: string }

export function agentNames(agents: readonly AgentHookTarget[]): string {
  return agents.map((agent) => formatAgentProductName(agent)).join(', ')
}

/** The modal content after Install: installed, approved but waiting for the CLI, or failed with Try again. */
export function AgentHookConsentResult({
  result: view,
  name,
  closeButton,
  onRetry,
  t
}: {
  result: AgentHookConsentResultView
  name: string
  closeButton: ReactNode
  onRetry: () => void
  t: Translate
}): React.JSX.Element {
  const done = view.kind === 'done'
  const heading =
    done && view.waiting
      ? t('agentHookConsent.approved', 'Hooks approved for {{agent}}', { agent: name })
      : done
        ? view.agents.length > 1
          ? t('agentHookConsent.installedMany', 'Hooks installed for {{count}} agents', {
              count: view.agents.length
            })
          : t('agentHookConsent.installed', 'Hooks installed for {{agent}}', {
              agent: name
            })
        : t('agentHookConsent.failed', 'Couldn’t install hooks for {{agent}}', {
            // Install for all can fail on a companion; name the one that failed.
            agent: formatAgentProductName(view.agent)
          })
  const detail =
    done && view.waiting
      ? t(
          'agentHookConsent.approvedNext',
          'Orca adds them where {{agent}} is installed, the next time it starts there.',
          { agent: name }
        )
      : done
        ? `${view.agents.length > 1 ? `${agentNames(view.agents)}. ` : ''}${t(
            'agentHookConsent.installedNext',
            'They apply the next time each one starts.'
          )}`
        : view.detail

  return (
    <>
      <DialogHeader>
        <div className="flex items-start gap-2">
          <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center" aria-hidden>
            {done ? (
              <CircleCheck className="size-4 text-status-success" />
            ) : (
              <CircleAlert className="size-4 text-destructive" />
            )}
          </span>
          <div className="min-w-0 flex-1 pt-0.5">
            <DialogTitle role="status">{heading}</DialogTitle>
          </div>
          {closeButton}
        </div>
        <div className="pl-7">
          <DialogDescription>{detail}</DialogDescription>
        </div>
      </DialogHeader>
      {done ? null : (
        <DialogFooter>
          <Button type="button" size="sm" onClick={onRetry}>
            {t('agentHookConsent.retry', 'Try again')}
          </Button>
        </DialogFooter>
      )}
    </>
  )
}
