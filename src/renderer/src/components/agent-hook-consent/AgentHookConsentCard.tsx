import { useEffect, useId, useState } from 'react'
import { Check, ChevronLeft, ChevronRight, CircleHelp, Loader2, X } from 'lucide-react'
import { toast } from 'sonner'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { openAgentSettingsAction } from '@/components/settings/navigation/open-agent-settings'
import { cn } from '@/lib/class-names'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type { AgentHookTarget } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { formatAgentProductName } from '../../../../shared/agent-status/presentation/agent-type-label'
import { isAgentHookInstallFailure } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { AgentHookConsentSlide, agentHookConsentSlides } from './AgentHookConsentSlides'
import {
  AgentHookConsentResult,
  agentNames,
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

const SLIDE_ADVANCE_MS = 5000
const SPINNER_DELAY_MS = 200
const SUCCESS_CLOSE_MS = 4000

type View = { kind: 'ask' } | { kind: 'installing' } | AgentHookConsentResultView

/** Asks, the first time an agent runs in Orca, to install the hooks that make Orca's view of it complete. */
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

function WhatHooksDo({
  agent,
  configPath,
  t
}: {
  agent: AgentHookTarget
  configPath: string
  t: Translate
}): React.JSX.Element {
  const name = formatAgentProductName(agent)
  const lines = [
    t(
      'agentHookConsent.safe.onlyOrca',
      'Only active in Orca. {{agent}} outside Orca works exactly as before.',
      {
        agent: name
      }
    ),
    t('agentHookConsent.safe.free', 'Free: no tokens or usage.'),
    t('agentHookConsent.safe.asks', '{{agent}} still asks you before acting, just like today.', {
      agent: name
    }),
    t('agentHookConsent.safe.turnOff', 'Turn off anytime in Settings › Agents.')
  ]
  return (
    <HoverCard openDelay={150} closeDelay={100}>
      <HoverCardTrigger asChild>
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          aria-label={t('agentHookConsent.whatHooksDo', 'What hooks do')}
        >
          <CircleHelp />
        </Button>
      </HoverCardTrigger>
      <HoverCardContent side="left" align="start">
        <div className="w-64 text-xs leading-relaxed">
          <ul className="space-y-1">
            {lines.map((line) => (
              <li key={line} className="grid grid-cols-[14px_1fr] gap-1.5">
                <Check className="mt-0.5 size-3 text-status-success" />
                <span>{line}</span>
              </li>
            ))}
          </ul>
          {configPath ? (
            <p className="mt-2 text-muted-foreground">
              {t('agentHookConsent.safe.writes', 'Adds Orca’s hooks to')}{' '}
              <span className="font-mono break-all">{configPath}</span>
            </p>
          ) : null}
        </div>
      </HoverCardContent>
    </HoverCard>
  )
}

function AllAgentsIconRow({ agents }: { agents: readonly AgentHookTarget[] }): React.JSX.Element {
  return (
    <TooltipProvider delayDuration={200}>
      <div className="flex flex-wrap items-center gap-1.5 pl-6 pt-1">
        {agents.map((agent) => {
          const label = formatAgentProductName(agent)
          return (
            <Tooltip key={agent}>
              <TooltipTrigger asChild>
                <span
                  role="img"
                  tabIndex={0}
                  aria-label={label}
                  title={label}
                  className="inline-flex size-4 shrink-0 items-center justify-center rounded-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <AgentTypeIcon agentType={agent} size={14} />
                </span>
              </TooltipTrigger>
              <TooltipContent side="top">{label}</TooltipContent>
            </Tooltip>
          )
        })}
      </div>
    </TooltipProvider>
  )
}

export function AgentHookConsentOfferCard({
  offer
}: {
  offer: AgentHookConsentCardOffer
}): React.JSX.Element {
  const t = useTranslate()
  const allAgentsDescriptionId = useId()
  const name = formatAgentProductName(offer.agent)
  const slides = agentHookConsentSlides(offer.agent)
  const [slide, setSlide] = useState(0)
  const [paused, setPaused] = useState(false)
  const [all, setAll] = useState(true)
  const [view, setView] = useState<View>({ kind: 'ask' })
  const [showSpinner, setShowSpinner] = useState(false)
  const [declining, setDeclining] = useState(false)
  const busy = view.kind === 'installing' || declining

  useEffect(() => {
    // One pass only: an unanswered card must not keep waking the renderer (arrows still navigate).
    if (
      view.kind !== 'ask' ||
      paused ||
      slide >= slides.length - 1 ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return
    }
    // Advancing is the carousel itself; it pauses while hidden, hovered or answered.
    return installWindowVisibilityInterval({
      run: () => setSlide((index) => Math.min(index + 1, slides.length - 1)),
      runOnVisible: () => {},
      intervalMs: SLIDE_ADVANCE_MS
    })
  }, [view.kind, paused, slide, slides.length])

  useEffect(() => {
    if (view.kind !== 'installing') {
      setShowSpinner(false)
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
  const install = async (): Promise<void> => {
    const agents = coversAll ? offer.agents : [offer.agent]
    setView({ kind: 'installing' })
    setAnsweringOnCard(true)
    try {
      const statuses = await trackAgentHookDecision(agents, () =>
        window.api.agentHookConsent.decide({ agents, decision: 'granted' })
      )
      const failed = statuses.find(isAgentHookInstallFailure)
      // Skipped means approved but nothing written yet (CLI not found on this side, e.g. only in WSL).
      const waiting = statuses.some(
        (status) => status.agent === offer.agent && status.state === 'skipped'
      )
      if (failed) {
        // A failure leaves the card open; answers from Settings must reach it again.
        setAnsweringOnCard(false)
      }
      setView(
        failed
          ? { kind: 'failed', agent: failed.agent, detail: failed.detail ?? failed.configPath }
          : { kind: 'done', agents, waiting }
      )
    } catch (error) {
      setAnsweringOnCard(false)
      setView({
        kind: 'failed',
        agent: offer.agent,
        detail: error instanceof Error ? error.message : String(error)
      })
    }
  }

  const neverAsk = async (): Promise<void> => {
    // Commit the decline before the next offer is built, and keep the card if it fails.
    setDeclining(true)
    setAnsweringOnCard(true)
    try {
      await trackAgentHookDecision([offer.agent], () =>
        window.api.agentHookConsent.decide({ agents: [offer.agent], decision: 'declined' })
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
    toast(
      t('agentHookConsent.declined.title', 'Didn’t install hooks for {{agent}}', { agent: name }),
      {
        description: t(
          'agentHookConsent.declined.description',
          'Install them anytime in Settings › Agents.'
        ),
        action: openAgentSettingsAction(undefined, t)
      }
    )
  }

  const later = (): void => closeAgentHookConsentOffer({ later: true })
  const closeButton = (
    <Button
      type="button"
      variant="ghost-muted"
      size="icon-xs"
      disabled={busy}
      onClick={view.kind === 'done' ? () => closeAgentHookConsentOffer({ later: false }) : later}
      aria-label={t('agentHookConsent.close', 'Close')}
    >
      <X />
    </Button>
  )

  if (view.kind === 'done' || view.kind === 'failed') {
    return (
      <AgentHookConsentResult
        result={view}
        name={name}
        closeButton={closeButton}
        onLater={later}
        onRetry={() => void install()}
        t={t}
      />
    )
  }

  return (
    <Card
      size="notice"
      role="complementary"
      aria-label={t('agentHookConsent.title', 'Install hooks for {{agent}}?', { agent: name })}
      className="overflow-hidden"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(event) => {
        // Focus moving within the card keeps it paused; leaving it resumes the one pass.
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setPaused(false)
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
          event.preventDefault()
          const step = event.key === 'ArrowRight' ? 1 : -1
          setSlide((index) => (index + step + slides.length) % slides.length)
        }
      }}
    >
      <div className="p-2">
        <div className="flex items-center gap-2 px-2 py-1">
          <span className="flex size-5 shrink-0 items-center justify-center" aria-hidden>
            <AgentTypeIcon agentType={offer.agent} size={16} />
          </span>
          <p className="min-w-0 flex-1 truncate text-[13px] font-semibold">
            {t('agentHookConsent.title', 'Install hooks for {{agent}}?', { agent: name })}
          </p>
          <WhatHooksDo agent={offer.agent} configPath={offer.configPath} t={t} />
          {closeButton}
        </div>
        <div
          className="mx-2 mt-2 overflow-hidden rounded-lg bg-(--notice-secondary)"
          // Once the pass ends, the samples hold still like an offscreen subtree; hover brings them back.
          data-animation-offscreen={!paused && slide >= slides.length - 1 ? '' : undefined}
        >
          <div
            className="flex items-stretch transition-transform duration-300 ease-out motion-reduce:transition-none"
            style={{ transform: `translateX(-${slide * 100}%)` }}
          >
            {slides.map((id, index) => (
              <div key={id} className="min-h-[200px] w-full shrink-0" aria-hidden={index !== slide}>
                <AgentHookConsentSlide id={id} agent={offer.agent} t={t} />
              </div>
            ))}
          </div>
        </div>
        <div className="flex items-center justify-center gap-2 pt-1.5">
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            aria-label={t('agentHookConsent.previous', 'Previous')}
            onClick={() => setSlide((index) => (index - 1 + slides.length) % slides.length)}
          >
            <ChevronLeft />
          </Button>
          <div className="flex items-center gap-1.5">
            {slides.map((id, index) => (
              <button
                key={id}
                type="button"
                aria-label={t('agentHookConsent.slideN', 'Slide {{n}}', { n: index + 1 })}
                aria-current={index === slide}
                onClick={() => setSlide(index)}
                className={cn(
                  'h-1.5 cursor-pointer rounded-full transition-[width,background-color]',
                  index === slide ? 'w-3.5 bg-popover-foreground' : 'w-1.5 bg-popover-foreground/25'
                )}
              />
            ))}
          </div>
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            aria-label={t('agentHookConsent.next', 'Next')}
            onClick={() => setSlide((index) => (index + 1) % slides.length)}
          >
            <ChevronRight />
          </Button>
        </div>
        {offer.agents.length > 1 ? (
          <div className="px-2 pt-2">
            <label className="flex cursor-pointer items-center gap-2">
              <Checkbox
                checked={all}
                disabled={busy}
                aria-describedby={allAgentsDescriptionId}
                onCheckedChange={(checked) => setAll(checked === true)}
              />
              <span className="min-w-0 text-[13px] leading-[18px]">
                {t('agentHookConsent.allAgents', 'Install for all my agents')}
              </span>
            </label>
            <AllAgentsIconRow agents={offer.agents} />
            <span id={allAgentsDescriptionId} className="sr-only">
              {agentNames(offer.agents)}
            </span>
          </div>
        ) : null}
        <div className="flex items-center gap-1 px-2 pt-2">
          <Button
            type="button"
            variant="ghost-muted"
            size="xs"
            className="-ml-2"
            disabled={busy}
            onClick={() => void neverAsk()}
          >
            {t('agentHookConsent.dontAsk', 'Don’t ask again')}
          </Button>
          <span className="ml-auto" />
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={later}>
            {t('agentHookConsent.later', 'Later')}
          </Button>
          <Button
            type="button"
            size="sm"
            className="w-20"
            disabled={busy}
            onClick={() => void install()}
          >
            {view.kind === 'installing' && showSpinner ? (
              <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
            ) : (
              t('agentHookConsent.install', 'Install')
            )}
          </Button>
        </div>
      </div>
    </Card>
  )
}
