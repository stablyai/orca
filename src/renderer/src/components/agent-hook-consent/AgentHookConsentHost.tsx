import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectProactiveSurfaceBusy } from '@/store/onboarding/onboarding-settled-gate'
import { trackWithResult } from '@/diagnostics/telemetry/telemetry'
import type { AgentHookConsentTarget } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type {
  AgentHookConsentOfferResult,
  AgentHookConsentSnapshot
} from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent-contract'
import { AGENT_HOOK_CONSENT_MAX_DURATION_MS } from '../../../../shared/telemetry/schemas/telemetry-agent-hook-consent-schemas'
import { watchAgentHookConsentArrivals } from './agent-hook-consent-arrivals'
import { AgentHookConsentCard } from './AgentHookConsentCard'

export type AgentHookConsentOffer = Extract<AgentHookConsentOfferResult, { status: 'offer' }>
type PromptAction =
  | 'install'
  | 'install_all'
  | 'dont_ask_again'
  | 'dismiss'
  | 'help_opened'
  | 'settings_opened'

export const CONSENT_CONTEXT = { surface: 'desktop_card', launchSource: 'desktop' } as const

/** One showing of the card; lives above the card so a remount never recounts it. */
export type AgentHookConsentPresentation = {
  offer: AgentHookConsentOffer
  visibleAt: number | null
  shown: boolean
  sending: boolean
  helpSent: boolean
}

// Main overwrites these with its own arm, so the renderer cannot forge them.
const MAIN_STAMPED = {
  agent_hook_consent_rollout_v1: 'unassigned',
  agent_hook_consent_active: true,
  host_kind: 'local'
} as const

export function trackConsentAction(p: AgentHookConsentPresentation, action: PromptAction): void {
  if (action === 'help_opened') {
    if (p.helpSent) {
      return
    }
    p.helpSent = true
  }
  const elapsed = p.visibleAt === null ? 0 : performance.now() - p.visibleAt
  void trackWithResult('agent_hook_consent_prompt_action', {
    ...MAIN_STAMPED,
    agent: p.offer.agent,
    surface: CONSENT_CONTEXT.surface,
    launch_source: CONSENT_CONTEXT.launchSource,
    action,
    elapsed_ms: Math.min(Math.max(Math.round(elapsed), 0), AGENT_HOOK_CONSENT_MAX_DURATION_MS)
  })
}

function sendPromptShown(p: AgentHookConsentPresentation): void {
  if (p.shown || p.sending || document.visibilityState !== 'visible') {
    return
  }
  p.visibleAt ??= performance.now()
  p.sending = true
  // Why latch on success only: main refuses a hidden or minimized window, so a later focus retries.
  void trackWithResult('agent_hook_consent_prompt_shown', {
    ...MAIN_STAMPED,
    agent: p.offer.agent,
    surface: CONSENT_CONTEXT.surface,
    launch_source: CONSENT_CONTEXT.launchSource
  }).then((sent) => {
    p.sending = false
    p.shown = sent === true
  })
}

/** Hides the card while another surface owns attention and revalidates it before showing again. */
export function useConsentCardVisible(
  presentation: AgentHookConsentPresentation,
  suspended: boolean,
  answering: boolean,
  revision: string,
  onStale: (snapshot: AgentHookConsentSnapshot | null) => void
): boolean {
  const [validated, setValidated] = useState(!suspended)
  if (suspended && validated) {
    setValidated(false)
  }
  const visible = validated && !suspended

  // Why recheck: the answer may have changed elsewhere while the card was hidden.
  useEffect(() => {
    if (suspended || validated || answering) {
      return
    }
    let live = true
    void window.api.agentHookConsent
      ?.read()
      .catch(() => null)
      .then((result) => {
        if (!live) {
          return
        }
        if (result?.status === 'active' && result.snapshot.revision === revision) {
          setValidated(true)
        } else {
          onStale(result?.status === 'active' ? result.snapshot : null)
        }
      })
    return () => {
      live = false
    }
  }, [suspended, validated, answering, revision, onStale])

  useEffect(() => {
    if (!visible) {
      return
    }
    const send = (): void => sendPromptShown(presentation)
    send()
    document.addEventListener('visibilitychange', send)
    window.addEventListener('focus', send)
    return () => {
      document.removeEventListener('visibilitychange', send)
      window.removeEventListener('focus', send)
    }
  }, [visible, presentation])
  return visible
}

type ConsentQueue = {
  waiting: AgentHookConsentTarget[]
  asked: Set<AgentHookConsentTarget>
  open: boolean
  stopped: boolean
  stop: () => void
}

/** Asks one local agent at a time; others that start meanwhile wait and are re-offered after it closes. */
export function AgentHookConsentHost({ onDone }: { onDone: () => void }): React.JSX.Element | null {
  const [presentation, setPresentation] = useState<AgentHookConsentPresentation | null>(null)
  const busy = useAppStoreFields(
    ['activeContextualTourId', 'activeModal', 'contextualToursOnboardingVisible'],
    selectProactiveSurfaceBusy
  )
  const queue = useRef<ConsentQueue>({
    waiting: [],
    asked: new Set<AgentHookConsentTarget>(),
    open: false,
    stopped: false,
    stop: () => {}
  })

  const showNext = useCallback(async (): Promise<void> => {
    const q = queue.current
    const agent = q.open || q.stopped || busy ? undefined : q.waiting.shift()
    const api = window.api.agentHookConsent
    if (!agent || !api) {
      return
    }
    q.open = true
    const result = await api.offer({ agent, context: CONSENT_CONTEXT }).catch(() => null)
    if (result?.status === 'offer') {
      setPresentation({
        offer: result,
        visibleAt: null,
        shown: false,
        sending: false,
        helpSent: false
      })
      return
    }
    q.open = false
    // Why stop: an inactive profile or a whole-computer answer closes every agent's question.
    if (result?.status === 'inactive' || (result?.status === 'closed' && result.snapshot.prompt)) {
      q.stopped = true
      q.stop()
      onDone()
      return
    }
    void showNext()
  }, [busy, onDone])

  useEffect(() => {
    void showNext()
  }, [showNext])

  const showNextRef = useRef(showNext)
  showNextRef.current = showNext
  useEffect(() => {
    const q = queue.current
    q.stop = watchAgentHookConsentArrivals(
      (agent) => !q.stopped && !q.asked.has(agent),
      (agent) => {
        q.asked.add(agent)
        q.waiting.push(agent)
        void showNextRef.current()
      }
    )
    return () => q.stop()
  }, [])

  const close = useCallback(
    (snapshot: AgentHookConsentSnapshot | null) => {
      const q = queue.current
      setPresentation(null)
      q.open = false
      if (snapshot?.prompt) {
        q.stopped = true
        q.waiting = []
        q.stop()
        onDone()
        return
      }
      void showNextRef.current()
    },
    [onDone]
  )

  // Why requeue: a fresh offer either asks again with current state or finds the question closed.
  const stale = useCallback(
    (snapshot: AgentHookConsentSnapshot | null) => {
      if (presentation && !snapshot?.prompt) {
        queue.current.waiting.unshift(presentation.offer.agent)
      }
      close(snapshot)
    },
    [presentation, close]
  )

  return presentation ? (
    <AgentHookConsentCard
      key={presentation.offer.revision}
      presentation={presentation}
      suspended={busy}
      onClose={close}
      onStale={stale}
    />
  ) : null
}
