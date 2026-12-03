import { useEffect, useRef, useState } from 'react'
import { Loader2, X } from 'lucide-react'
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
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { openAgentSettingsAction } from '@/components/settings/navigation/open-agent-settings'
import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { formatAgentProductName } from '../../../../shared/agent-status/presentation/agent-type-label'
import { isAgentHookInstallFailure } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { AgentHookAllAgentsToggle } from './AgentHookAllAgentsToggle'
import { AgentHookHelpPopover } from './AgentHookHelpPopover'
import {
  agentNames,
  AgentHookConsentResult,
  describeInstalledAgents,
  type AgentHookConsentResultView
} from './AgentHookConsentResult'
import {
  closeAgentHookConsentOffer,
  setAnsweringOnCard,
  startAgentHookConsentWatch,
  useAgentHookConsentOffer,
  type AgentHookConsentCardOffer
} from './agent-hook-consent-queue'
import { trackAgentHookDecision } from './agent-hook-status-events'

const SPINNER_DELAY_MS = 200
const SUCCESS_CLOSE_MS = 4000

type View = { kind: 'ask' } | { kind: 'installing' } | AgentHookConsentResultView

function hookBenefitBody(agent: AgentHookTarget, name: string, t: Translate): string {
  if (agent === 'claude') {
    return t(
      'agentHookConsent.body.claude',
      'Hooks let {{agent}} tell Orca what it’s doing. Without them you lose approval alerts and subagent tracking, and status is less accurate.',
      { agent: name }
    )
  }
  if (agent === 'codex') {
    return t(
      'agentHookConsent.body.codex',
      'Hooks let {{agent}} tell Orca what it’s doing. Without them you lose richer notifications and details on what it’s waiting on, and status is less accurate.',
      { agent: name }
    )
  }
  return t(
    'agentHookConsent.body.other',
    'Hooks let {{agent}} tell Orca what it’s doing. Without them you lose richer notifications and workspace details, and status is less accurate.',
    { agent: name }
  )
}

/** Asks, in a modal the first time an agent runs in Orca, to install the hooks that make Orca's view of it complete. */
export function AgentHookConsentCard(): React.JSX.Element | null {
  const offer = useAgentHookConsentOffer()
  useEffect(() => {
    // Why: a paired browser's agents run on the host, whose own desktop asks.
    if (isPairedWebClientWindow()) {
      return
    }
    return startAgentHookConsentWatch()
  }, [])
  return offer ? <AgentHookConsentOfferCard key={offer.agent} offer={offer} /> : null
}

export function AgentHookConsentOfferCard({
  offer
}: {
  offer: AgentHookConsentCardOffer
}): React.JSX.Element {
  const t = useTranslate()
  const name = formatAgentProductName(offer.agent)
  const [all, setAll] = useState(true)
  const [view, setView] = useState<View>({ kind: 'ask' })
  const [retrying, setRetrying] = useState(false)
  const [showSpinner, setShowSpinner] = useState(false)
  const [declining, setDeclining] = useState(false)
  const [savingDismissal, setSavingDismissal] = useState(false)
  const dismissInFlight = useRef(false)
  const busy = view.kind === 'installing' || retrying || declining || savingDismissal

  useEffect(() => {
    if (view.kind !== 'installing') {
      return
    }
    const timer = setTimeout(() => setShowSpinner(true), SPINNER_DELAY_MS)
    return () => clearTimeout(timer)
  }, [view.kind])

  useEffect(() => {
    if (view.kind !== 'done') {
      return
    }
    const timer = setTimeout(() => closeAgentHookConsentOffer({ later: false }), SUCCESS_CLOSE_MS)
    return () => clearTimeout(timer)
  }, [view.kind])

  const coversAll = all && offer.agents.length > 1
  const install = async (retryAgents?: readonly AgentHookTarget[]): Promise<void> => {
    const agents = retryAgents ? [...retryAgents] : coversAll ? offer.agents : [offer.agent]
    if (retryAgents) {
      setRetrying(true)
    } else {
      setView({ kind: 'installing' })
    }
    setAnsweringOnCard(true)
    try {
      const statuses = await trackAgentHookDecision(agents, () =>
        window.api.agentHookConsent.decide({ agents, decision: 'granted' })
      )
      const failedStatuses = statuses.filter(isAgentHookInstallFailure)
      // Skipped means approved but nothing written yet (CLI not found on this side, e.g. only in WSL).
      const waiting = statuses.some(
        (status) => status.agent === agents[0] && status.state === 'skipped'
      )
      if (failedStatuses.length > 0) {
        for (const failed of failedStatuses) {
          console.error(
            `[agent-hooks] Install failed for ${failed.agent}:`,
            failed.detail ?? failed.configPath
          )
        }
        const installedAgents = statuses
          .filter((status) => status.state === 'installed')
          .map((status) => status.agent)
        if (installedAgents.length > 0) {
          const installed = describeInstalledAgents(installedAgents, t)
          toast(installed.title, { description: installed.detail })
        }
        // A failure leaves the dialog open; answers from Settings must reach it again.
        setAnsweringOnCard(false)
        setView({
          kind: 'failed',
          failures: failedStatuses.map(({ agent, configPath, failureKind }) => ({
            agent,
            configPath: configPath || (agent === offer.agent ? offer.configPath : ''),
            failureKind
          }))
        })
      } else {
        setView({ kind: 'done', agents, waiting })
      }
    } catch (error) {
      console.error('[agent-hooks] Install request failed:', error)
      setAnsweringOnCard(false)
      setView({
        kind: 'failed',
        failures: agents.map((agent) => ({
          agent,
          configPath: agent === offer.agent ? offer.configPath : ''
        }))
      })
    }
    setRetrying(false)
  }

  const neverAsk = async (): Promise<void> => {
    // Commit the decline before the next offer is built, and keep the dialog if it fails.
    const agents = view.kind === 'failed' ? view.failures.map(({ agent }) => agent) : [offer.agent]
    setDeclining(true)
    setAnsweringOnCard(true)
    let removals: AgentHookInstallStatus[]
    try {
      removals = await trackAgentHookDecision(agents, () =>
        window.api.agentHookConsent.decide({ agents, decision: 'declined' })
      )
    } catch (error) {
      setAnsweringOnCard(false)
      setDeclining(false)
      toast.error(t('agentHookConsent.declineFailed', 'Couldn’t save your choice'), {
        description: error instanceof Error ? error.message : String(error)
      })
      return
    }
    closeAgentHookConsentOffer({ later: false })
    const failed = removals.filter(
      (status) => status.state === 'error' || status.managedHooksPresent
    )
    if (failed.length > 0) {
      for (const status of failed) {
        console.error(`[agent-hooks] Removal failed for ${status.agent}:`, status.detail)
      }
      toast.error(
        t('agentHookConsent.removeFailed', 'Couldn’t remove hooks for {{agent}}', {
          agent: agentNames(failed.map(({ agent }) => agent))
        }),
        { action: openAgentSettingsAction(undefined, t) }
      )
      return
    }
    toast(
      t('agentHookConsent.declined.title', 'Didn’t install hooks for {{agent}}', {
        agent: agentNames(agents)
      }),
      {
        description: t(
          'agentHookConsent.declined.description',
          'Install them anytime in Settings › Agents.'
        ),
        action: openAgentSettingsAction(undefined, t)
      }
    )
  }

  const dismiss = async (): Promise<void> => {
    if (busy || dismissInFlight.current) {
      return
    }
    if (view.kind === 'ask') {
      dismissInFlight.current = true
      setSavingDismissal(true)
      setAnsweringOnCard(true)
      try {
        await window.api.agentHookConsent.dismiss(offer.agent)
      } catch (error) {
        dismissInFlight.current = false
        setSavingDismissal(false)
        setAnsweringOnCard(false)
        toast.error(t('agentHookConsent.declineFailed', 'Couldn’t save your choice'), {
          description: error instanceof Error ? error.message : String(error)
        })
        return
      }
    }
    closeAgentHookConsentOffer({ later: view.kind !== 'done' })
  }

  const closeButton = (
    <Button
      type="button"
      variant="ghost-muted"
      size="icon-xs"
      disabled={busy}
      onClick={() => void dismiss()}
      aria-label={t('agentHookConsent.close', 'Close')}
    >
      <X />
    </Button>
  )

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          void dismiss()
        }
      }}
    >
      <DialogContent size="confirm" scrollable busy={busy} showCloseButton={false}>
        {view.kind === 'done' || view.kind === 'failed' ? (
          <AgentHookConsentResult
            result={view}
            closeButton={closeButton}
            busy={busy}
            onNeverAsk={() => void neverAsk()}
            onRetry={() => {
              if (view.kind === 'failed') {
                void install(view.failures.map(({ agent }) => agent))
              }
            }}
            t={t}
          />
        ) : (
          <>
            <DialogHeader>
              <div className="flex items-start gap-2">
                <span
                  className="mt-0.5 flex size-5 shrink-0 items-center justify-center"
                  aria-hidden
                >
                  <AgentTypeIcon agentType={offer.agent} size={16} />
                </span>
                <div className="min-w-0 flex-1 pt-0.5">
                  <DialogTitle>
                    {t('agentHookConsent.title', 'Orca works best with hooks')}
                  </DialogTitle>
                </div>
                <AgentHookHelpPopover agent={offer.agent} configPath={offer.configPath} t={t} />
                {closeButton}
              </div>
              <div className="pt-1">
                <DialogDescription>{hookBenefitBody(offer.agent, name, t)}</DialogDescription>
              </div>
            </DialogHeader>
            {offer.agents.length > 1 ? (
              <AgentHookAllAgentsToggle
                agents={offer.agents}
                checked={all}
                disabled={busy}
                onCheckedChange={setAll}
                t={t}
              />
            ) : null}
            <DialogFooter
              start={
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="xs"
                  disabled={busy}
                  onClick={() => void neverAsk()}
                >
                  {t('agentHookConsent.dontAsk', 'Don’t ask again')}
                </Button>
              }
            >
              <Button type="button" size="sm" disabled={busy} onClick={() => void install()}>
                <span className="inline-grid place-items-center">
                  <span
                    className={
                      view.kind === 'installing' && showSpinner
                        ? 'col-start-1 row-start-1 invisible'
                        : 'col-start-1 row-start-1'
                    }
                  >
                    {t('agentHookConsent.installHooks', 'Install hooks')}
                  </span>
                  {view.kind === 'installing' && showSpinner ? (
                    <Loader2 className="col-start-1 row-start-1 size-4 animate-spin motion-reduce:animate-none" />
                  ) : null}
                </span>
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
