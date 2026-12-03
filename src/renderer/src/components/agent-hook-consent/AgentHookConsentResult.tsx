import { Fragment, type ReactNode } from 'react'
import { CircleAlert, CircleCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { Translate } from '@/i18n/use-translate'
import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { formatAgentProductName } from '../../../../shared/agent-status/presentation/agent-type-label'

type InstallFailure = Pick<AgentHookInstallStatus, 'agent' | 'configPath' | 'failureKind'>

export type AgentHookConsentResultView =
  | { kind: 'done'; agents: AgentHookTarget[]; waiting: boolean }
  | { kind: 'failed'; failures: InstallFailure[] }

export function agentNames(agents: readonly AgentHookTarget[]): string {
  return agents.map((agent) => formatAgentProductName(agent)).join(', ')
}

export function describeInstalledAgents(agents: AgentHookTarget[], t: Translate) {
  const title =
    agents.length > 1
      ? t('agentHookConsent.installedMany', 'Hooks installed for {{count}} agents', {
          count: agents.length
        })
      : t('agentHookConsent.installed', 'Hooks installed for {{agent}}', {
          agent: agentNames(agents)
        })
  const next = t('agentHookConsent.installedNext', 'They apply the next time each one starts.')
  return {
    title,
    detail: agents.length > 1 ? `${agentNames(agents)}. ${next}` : next
  }
}

function describeFailure(
  { failureKind, configPath }: InstallFailure,
  t: Translate,
  compact: boolean
) {
  const retry = t('agentHookConsent.error.retryFix', 'Try again.')
  switch (failureKind) {
    case 'parse':
      return {
        reason: compact
          ? t('agentHookConsent.error.shortParse', 'Syntax error in {{path}}')
          : configPath
            ? t(
                'agentHookConsent.error.parseReason',
                'Its settings file {{path}} has a syntax error, so Orca left it untouched.'
              )
            : t(
                'agentHookConsent.error.parseReasonNoPath',
                'Its settings file has a syntax error, so Orca left it untouched.'
              ),
        step: t('agentHookConsent.error.parseFix', 'Fix the file, then try again.')
      }
    case 'write':
      return {
        reason: compact
          ? t('agentHookConsent.error.shortWrite', 'Can’t write to {{path}}')
          : t('agentHookConsent.error.writeReason', 'Orca can’t write to {{path}}.'),
        step: t('agentHookConsent.error.writeFix', 'Check the file’s permissions, then try again.')
      }
    case 'race':
      return {
        reason: compact
          ? t('agentHookConsent.error.shortRace', '{{path}} changed')
          : t('agentHookConsent.error.raceReason', '{{path}} changed while Orca was updating it.'),
        step: retry
      }
    case undefined:
      return {
        reason: compact
          ? t('agentHookConsent.error.shortOther', 'Couldn’t update {{path}}')
          : t('agentHookConsent.error.otherReason', 'Orca couldn’t update {{path}}.'),
        step: retry
      }
  }
}

function FailureReason({
  reason,
  path,
  t
}: {
  reason: string
  path: string
  t: Translate
}): ReactNode {
  const [before, after] = reason.split('{{path}}')
  if (after === undefined) {
    return reason
  }
  return (
    <>
      {before}
      {path ? (
        <code className="rounded bg-muted px-1.5 font-mono text-xs text-foreground [box-decoration-break:clone]">
          {Array.from(path.matchAll(/[^/\\]*[/\\]|[^/\\]+/g), (match) => (
            <Fragment key={`${match.index}-${match[0]}`}>
              {match.index > 0 && <wbr />}
              <span className="whitespace-nowrap">{match[0]}</span>
            </Fragment>
          ))}
        </code>
      ) : (
        t('agentHookConsent.error.settingsFile', 'the settings file')
      )}
      {after}
    </>
  )
}

/** The modal content after Install or Try again. */
export function AgentHookConsentResult({
  result,
  closeButton,
  busy,
  onNeverAsk,
  onRetry,
  t
}: {
  result: AgentHookConsentResultView
  closeButton: ReactNode
  busy: boolean
  onNeverAsk: () => void
  onRetry: () => void
  t: Translate
}): React.JSX.Element {
  let title: string
  let description: ReactNode
  if (result.kind === 'done') {
    if (result.waiting) {
      const agent = formatAgentProductName(result.agents[0])
      title = t('agentHookConsent.approved', 'Hooks approved for {{agent}}', { agent })
      description = t(
        'agentHookConsent.approvedNext',
        'Orca adds them where {{agent}} is installed, the next time it starts there.',
        { agent }
      )
    } else {
      const installed = describeInstalledAgents(result.agents, t)
      title = installed.title
      description = installed.detail
    }
  } else if (result.failures.length === 1) {
    const failure = result.failures[0]
    title = t('agentHookConsent.error.titleSingle', 'Couldn’t add hooks to {{agent}}', {
      agent: formatAgentProductName(failure.agent)
    })
    const { reason, step } = describeFailure(failure, t, false)
    description = (
      <div className="space-y-2">
        <p>
          <FailureReason reason={reason} path={failure.configPath} t={t} />
        </p>
        <p>{step}</p>
      </div>
    )
  } else {
    title = t('agentHookConsent.error.titleMany', 'Couldn’t add hooks to {{count}} agents', {
      count: result.failures.length
    })
    description = (
      <ul className="space-y-1.5">
        {result.failures.map((failure) => (
          <li key={failure.agent}>
            <span className="font-medium text-foreground">
              {formatAgentProductName(failure.agent)}
            </span>
            {': '}
            <FailureReason
              reason={describeFailure(failure, t, true).reason}
              path={failure.configPath}
              t={t}
            />
          </li>
        ))}
      </ul>
    )
  }

  return (
    <>
      <DialogHeader>
        <div className="flex items-start gap-2">
          <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center" aria-hidden>
            {result.kind === 'done' ? (
              <CircleCheck className="size-4 text-status-success" />
            ) : (
              <CircleAlert className="size-4 text-destructive" />
            )}
          </span>
          <div className="min-w-0 flex-1 pt-0.5">
            <DialogTitle role="status">{title}</DialogTitle>
          </div>
          {closeButton}
        </div>
        <div className="pt-1">
          <DialogDescription asChild className="overflow-x-auto">
            <div>
              {description}
              {result.kind === 'failed' ? (
                <p className="mt-2">
                  {t(
                    'agentHookConsent.safe.scope',
                    'Hooks enable detailed status updates and notifications for agent CLIs running in Orca’s terminals. Orca’s chat UI works without these hooks.'
                  )}
                </p>
              ) : null}
            </div>
          </DialogDescription>
        </div>
      </DialogHeader>
      {result.kind === 'failed' && (
        <DialogFooter
          start={
            <Button
              type="button"
              variant="ghost-muted"
              size="xs"
              disabled={busy}
              onClick={onNeverAsk}
            >
              {t('agentHookConsent.dontAsk', 'Don’t ask again')}
            </Button>
          }
        >
          <Button type="button" size="sm" disabled={busy} onClick={onRetry}>
            {t('agentHookConsent.retry', 'Try again')}
          </Button>
        </DialogFooter>
      )}
    </>
  )
}
