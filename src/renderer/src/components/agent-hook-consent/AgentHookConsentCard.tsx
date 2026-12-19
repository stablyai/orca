import { useEffect, useState, type ReactNode } from 'react'
import { CircleAlert, CircleCheck, Loader2, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { INLINE_ACTION_CLASS_NAMES } from '@/components/ui/sonner'
import { Card } from '@/components/ui/card'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { openAgentSettingsAction } from '@/components/settings/navigation/open-agent-settings'
import {
  isAgentHookInstallFailure,
  type AgentHookConsentTarget
} from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type {
  AgentHookConsentAnswerResult,
  AgentHookConsentChoice,
  AgentHookConsentInstallRow,
  AgentHookConsentSnapshot
} from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent-contract'
import {
  AgentHookAllAgentsToggle,
  AgentHookHelpPopover,
  ConfigPath,
  isCleanRefusal,
  formatAgentProductName
} from './AgentHookConsentParts'
import {
  CONSENT_CONTEXT,
  trackConsentAction,
  type AgentHookConsentPresentation,
  useConsentCardVisible
} from './AgentHookConsentHost'

const SUCCESS_CLOSE_MS = 4000

type View =
  | { kind: 'ask' }
  | { kind: 'done'; agents: AgentHookConsentTarget[] }
  | { kind: 'failed'; failures: AgentHookConsentInstallRow[]; installed: AgentHookConsentTarget[] }

// Why partial counts: managed hooks are written and only await the agent's own approval.
const isInstalled = (row: AgentHookConsentInstallRow): boolean =>
  !isAgentHookInstallFailure(row) && (row.state === 'installed' || row.state === 'partial')

export const agentNames = (agents: readonly AgentHookConsentTarget[]): string =>
  agents.map((agent) => formatAgentProductName(agent)).join(', ')

function failureText({ failureKind }: AgentHookConsentInstallRow, t: Translate): string {
  switch (failureKind) {
    case 'parse':
      return t(
        'agentHookConsent.error.parse',
        'Syntax error in {{path}}. Fix the file, then try again.'
      )
    case 'write':
      return t(
        'agentHookConsent.error.write',
        'Can’t write to {{path}}. Check the file’s permissions, then try again.'
      )
    case 'race':
      return t('agentHookConsent.error.race', '{{path}} changed. Try again.')
    case undefined:
      return t('agentHookConsent.error.other', 'Couldn’t update {{path}}. Try again.')
  }
}

function FailureLine({ row, t }: { row: AgentHookConsentInstallRow; t: Translate }): ReactNode {
  const [before, after = ''] = failureText(row, t).split('{{path}}')
  return (
    <>
      {before}
      {row.configPath ? (
        <ConfigPath path={row.configPath} />
      ) : (
        t('agentHookConsent.error.settingsFile', 'the settings file')
      )}
      {after}
    </>
  )
}

/** Answers one sequentially, threading each revision so a later agent is not stale. */
async function answerEach(
  choice: AgentHookConsentChoice,
  agents: readonly AgentHookConsentTarget[],
  revision: string
): Promise<Extract<AgentHookConsentAnswerResult, { status: 'answered' | 'stale' }> | null> {
  const api = window.api.agentHookConsent
  let last: Extract<AgentHookConsentAnswerResult, { status: 'answered' }> | null = null
  let current = revision
  const rows: AgentHookConsentInstallRow[] = []
  for (const agent of agents) {
    const result = await api
      ?.answer({ choice, agent, revision: current, context: CONSENT_CONTEXT })
      .catch(() => null)
    if (!result || result.status === 'error' || result.status === 'inactive') {
      return null
    }
    if (result.status === 'stale') {
      return result
    }
    rows.push(...result.rows)
    current = result.snapshot.revision
    last = { ...result, rows }
  }
  return last
}

export function AgentHookConsentCard({
  presentation,
  suspended,
  onClose,
  onStale
}: {
  presentation: AgentHookConsentPresentation
  /** A tour, modal or onboarding owns attention; hide without losing the card's state. */
  suspended: boolean
  onClose: (snapshot: AgentHookConsentSnapshot | null) => void
  onStale: (snapshot: AgentHookConsentSnapshot | null) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { offer } = presentation
  const [all, setAll] = useState(true)
  const [view, setView] = useState<View>({ kind: 'ask' })
  const [snapshot, setSnapshot] = useState<AgentHookConsentSnapshot>(offer.snapshot)
  const [working, setWorking] = useState<'install' | 'other' | null>(null)
  const visible = useConsentCardVisible(
    presentation,
    suspended,
    working !== null,
    snapshot.revision,
    onStale
  )

  useEffect(() => {
    if (view.kind !== 'done') {
      return
    }
    const timer = setTimeout(() => onClose(snapshot), SUCCESS_CLOSE_MS)
    return () => clearTimeout(timer)
  }, [view.kind, snapshot, onClose])

  const run = async (
    kind: 'install' | 'other',
    choice: AgentHookConsentChoice,
    agents: readonly AgentHookConsentTarget[],
    revision: string
  ) => {
    setWorking(kind)
    const result = await answerEach(choice, agents, revision)
    setWorking(null)
    if (!result) {
      toast.error(t('agentHookConsent.saveFailed', 'Couldn’t save your choice'))
      return null
    }
    if (result.status === 'stale') {
      onClose(result.snapshot)
      return null
    }
    setSnapshot(result.snapshot)
    return result
  }

  const showInstallResult = (
    rows: AgentHookConsentInstallRow[],
    attempted: readonly AgentHookConsentTarget[],
    alreadyInstalled: AgentHookConsentTarget[]
  ) => {
    const installed = [...alreadyInstalled]
    const failures: AgentHookConsentInstallRow[] = []
    for (const agent of attempted) {
      const row = rows.find((r) => r.agent === agent)
      if (row && isInstalled(row)) {
        installed.push(agent)
      } else {
        failures.push(
          row ?? { agent, state: 'not_installed', managedHooksPresent: false, configPath: '' }
        )
      }
    }
    setView(
      failures.length > 0
        ? { kind: 'failed', failures, installed }
        : { kind: 'done', agents: installed }
    )
  }

  const install = async (): Promise<void> => {
    const choice = all ? 'install_all' : 'install'
    trackConsentAction(presentation, choice)
    const result = await run('install', choice, [offer.agent], offer.revision)
    if (result) {
      showInstallResult(result.rows, all ? offer.agents : [offer.agent], [])
    }
  }

  const retry = async (
    failed: AgentHookConsentInstallRow[],
    installed: AgentHookConsentTarget[]
  ) => {
    const agents = failed.map((row) => row.agent)
    const result = await run('install', 'install', agents, snapshot.revision)
    if (result) {
      showInstallResult(result.rows, agents, installed)
    }
  }

  const neverAsk = async (): Promise<void> => {
    trackConsentAction(presentation, 'dont_ask_again')
    // Why: after a failed install only the failed agents are declined; the others keep their answer.
    const declined = view.kind === 'failed' ? view.failures.map((row) => row.agent) : [offer.agent]
    const result = await run(
      'other',
      view.kind === 'failed' ? 'settings_remove' : 'dont_ask_again',
      declined,
      snapshot.revision
    )
    if (!result) {
      return
    }
    onClose(result.snapshot)
    const failed = view.kind === 'failed' ? view.failures : []
    const leftovers = result.rows.filter(
      (row) => row.managedHooksPresent || (row.state === 'error' && !isCleanRefusal(row, failed))
    )
    const settings = openAgentSettingsAction(undefined, t)
    const action = {
      ...settings,
      onClick: () => {
        trackConsentAction(presentation, 'settings_opened')
        settings.onClick()
      }
    }
    if (leftovers.length > 0) {
      toast.error(
        t('agentHookConsent.removeFailed', 'Couldn’t remove hooks for {{agent}}', {
          agent: agentNames(leftovers.map((row) => row.agent))
        }),
        { action, classNames: INLINE_ACTION_CLASS_NAMES }
      )
      return
    }
    toast(
      t('agentHookConsent.declined.title', 'Didn’t install hooks for {{agent}}', {
        agent: agentNames(declined)
      }),
      {
        description: t(
          'agentHookConsent.declined.description',
          'Install them anytime in Settings › Agents.'
        ),
        action,
        classNames: INLINE_ACTION_CLASS_NAMES
      }
    )
  }

  const dismiss = (): void => {
    if (view.kind === 'ask') {
      trackConsentAction(presentation, 'dismiss')
      void window.api.agentHookConsent
        ?.answer({
          choice: 'dismiss',
          agent: offer.agent,
          revision: snapshot.revision,
          context: CONSENT_CONTEXT
        })
        .catch(() => null)
    }
    onClose(view.kind === 'ask' ? null : snapshot)
  }

  const busy = working !== null
  let icon: ReactNode
  let title: string
  let body: ReactNode
  if (view.kind === 'ask') {
    icon = <AgentTypeIcon agentType={offer.agent} size={16} />
    title = t('agentHookConsent.title', 'Orca works best with hooks')
    body = t(
      'agentHookConsent.body',
      'Hooks add status updates and notifications to CLI agents in Orca’s terminals. Hooks are free and invisible. Turn them off at any time in Settings › Agents.'
    )
  } else if (view.kind === 'done') {
    icon = <CircleCheck className="size-4 text-status-success" />
    const many = view.agents.length > 1
    title = many
      ? t('agentHookConsent.installedMany', 'Hooks installed for {{count}} agents', {
          count: view.agents.length
        })
      : t('agentHookConsent.installed', 'Hooks installed for {{agent}}', {
          agent: agentNames(view.agents)
        })
    const next = t('agentHookConsent.installedNext', 'They apply the next time each one starts.')
    body = many ? `${agentNames(view.agents)}. ${next}` : next
  } else {
    icon = <CircleAlert className="size-4 text-destructive" />
    const [first] = view.failures
    title =
      view.failures.length === 1
        ? t('agentHookConsent.error.title', 'Couldn’t add hooks to {{agent}}', {
            agent: formatAgentProductName(first.agent)
          })
        : t('agentHookConsent.error.titleMany', 'Couldn’t add hooks to {{count}} agents', {
            count: view.failures.length
          })
    body =
      view.failures.length === 1 ? (
        <FailureLine row={first} t={t} />
      ) : (
        <ul className="space-y-1.5">
          {view.failures.map((row) => (
            <li key={row.agent}>
              <span className="font-medium text-foreground">
                {formatAgentProductName(row.agent)}
              </span>
              {': '}
              <FailureLine row={row} t={t} />
            </li>
          ))}
        </ul>
      )
  }

  return (
    <Card
      size="notice"
      role="complementary"
      aria-labelledby="agent-hook-consent-title"
      className={cn(!visible && 'hidden')}
    >
      <div className="flex flex-col gap-3 p-5">
        <div>
          <div className="flex items-start gap-2">
            <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center" aria-hidden>
              {icon}
            </span>
            <h3
              id="agent-hook-consent-title"
              role={view.kind === 'ask' ? undefined : 'status'}
              className="min-w-0 flex-1 pt-0.5 text-[15px] leading-snug font-semibold"
            >
              {title}
            </h3>
            {view.kind === 'ask' ? (
              <AgentHookHelpPopover
                configPath={offer.configPath}
                onOpen={() => trackConsentAction(presentation, 'help_opened')}
                t={t}
              />
            ) : null}
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              disabled={busy}
              onClick={dismiss}
              aria-label={t('agentHookConsent.close', 'Close')}
            >
              <X />
            </Button>
          </div>
          <div className="pt-1 text-[13px] leading-normal text-muted-foreground">{body}</div>
        </div>
        {view.kind === 'ask' ? (
          <AgentHookAllAgentsToggle
            agents={offer.agents}
            checked={all}
            disabled={busy}
            onCheckedChange={setAll}
            t={t}
          />
        ) : null}
        {view.kind !== 'done' ? (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="ghost-muted"
              size="sm-notice"
              className="-ml-3"
              disabled={busy}
              onClick={() => void neverAsk()}
            >
              {t('agentHookConsent.dontAsk', 'Don’t ask again')}
            </Button>
            <Button
              type="button"
              size="sm-notice"
              className="ml-auto"
              disabled={busy}
              onClick={() =>
                void (view.kind === 'failed' ? retry(view.failures, view.installed) : install())
              }
            >
              <span className="inline-grid place-items-center">
                <span
                  className={cn('col-start-1 row-start-1', working === 'install' && 'invisible')}
                >
                  {view.kind === 'failed'
                    ? t('agentHookConsent.retry', 'Try again')
                    : t('agentHookConsent.installHooks', 'Install hooks')}
                </span>
                {working === 'install' ? (
                  <Loader2 className="col-start-1 row-start-1 size-4 animate-spin motion-reduce:animate-none" />
                ) : null}
              </span>
            </Button>
          </div>
        ) : null}
      </div>
    </Card>
  )
}
