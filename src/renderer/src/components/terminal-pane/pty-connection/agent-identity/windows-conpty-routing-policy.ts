import {
  isTuiAgent,
  TUI_AGENT_CONFIG
} from '../../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { PaneForegroundAgentEntry } from '@/store/slices/agent-status/pane-authority/pane-foreground-agent'

export const HOOK_ROUTING_INCONCLUSIVE_COOLDOWN_MS = 30_000

export type InconclusiveHookRoutingSample = {
  agent: string
  at: number
}

export function agentUsesWindowsShiftEnterCsiURouting(agent: string | null | undefined): boolean {
  return isTuiAgent(agent) && TUI_AGENT_CONFIG[agent].windowsShiftEnterEncoding === 'csi-u'
}

export function agentUsesWindowsConptyCsiURouting(agent: string | null | undefined): boolean {
  if (!isTuiAgent(agent)) {
    return false
  }
  const config = TUI_AGENT_CONFIG[agent]
  return config.ctrlEnterEncoding === 'csi-u' || config.windowsShiftEnterEncoding === 'csi-u'
}

export function isHookRoutingCooldownActive(
  lastInconclusive: InconclusiveHookRoutingSample | null,
  hookAgent: string | null | undefined,
  now = Date.now()
): boolean {
  return (
    Boolean(hookAgent) &&
    lastInconclusive !== null &&
    lastInconclusive.agent === hookAgent &&
    now - lastInconclusive.at < HOOK_ROUTING_INCONCLUSIVE_COOLDOWN_MS
  )
}

export function demoteInheritedForegroundEntry(
  foreground: PaneForegroundAgentEntry | undefined
): PaneForegroundAgentEntry | null {
  if (
    !foreground ||
    (foreground.routingTrusted !== true &&
      foreground.routingConfirmationPending !== true &&
      foreground.shellForeground !== true)
  ) {
    return null
  }
  // Preserve explicit revocations and prior shell proof so reattach cannot restore stale title authority.
  const preserveRoutingRevoked =
    foreground.routingRevoked === true ||
    (foreground.agent === null && foreground.shellForeground === true)
  return {
    agent: foreground.agent,
    ...(foreground.agentEvidence ? { agentEvidence: foreground.agentEvidence } : {}),
    ...(preserveRoutingRevoked ? { routingRevoked: true } : {}),
    shellForeground: false
  }
}

export function shouldSkipVisibleForegroundSamplingForLiveHook(args: {
  forceRoutingConfirmation: boolean
  hasLiveHookAgentIcon: boolean
  hookAgent: string | null | undefined
  isLocalWindowsConpty: boolean
  allowDemotedShiftEnterRevalidation?: boolean
  inInconclusiveCooldown?: boolean
}): boolean {
  if (args.forceRoutingConfirmation || !args.hasLiveHookAgentIcon) {
    return false
  }
  if (args.inInconclusiveCooldown) {
    return true
  }
  if (args.allowDemotedShiftEnterRevalidation) {
    return false
  }
  // Hooks cannot grant CSI-u routing authority; on local Windows ConPTY confirm the foreground process once.
  return !(args.isLocalWindowsConpty && agentUsesWindowsConptyCsiURouting(args.hookAgent))
}

export type VisibleForegroundSamplerDeps = {
  getBindingKey: () => string | null
  isVisible: () => boolean
  isPending: () => boolean
  setPending: (pending: boolean) => void
  isSettled: () => boolean
  setSettled: (settled: boolean) => void
  getForeground: () => PaneForegroundAgentEntry | undefined
  setForeground: (entry: PaneForegroundAgentEntry) => void
  hasLiveHookAgentIcon: () => boolean
  getHookAgent: () => string | null
  isLocalWindowsConpty: () => boolean
  expectsLaunchAgent: () => boolean
  onVisiblePtyBound: (expectsAgent: boolean) => boolean
  now?: () => number
}

export function createVisibleForegroundSampler(deps: VisibleForegroundSamplerDeps) {
  const now = deps.now ?? Date.now
  let validatedRoutingBindingKey: string | null = null
  let activeHookRoutingSampleAgent: string | null = null
  let activeHookRoutingSampleBindingKey: string | null = null
  let lastInconclusiveHookRouting: InconclusiveHookRoutingSample | null = null
  let needsDemotedShiftEnterRevalidation = false
  let pendingExternalShiftEnterDemotion = false

  return {
    noteInheritedDemotion(previous: PaneForegroundAgentEntry | undefined): void {
      if (
        previous &&
        (previous.routingTrusted === true ||
          previous.routingConfirmationPending === true ||
          previous.routingRevoked === true) &&
        agentUsesWindowsShiftEnterCsiURouting(previous.agent)
      ) {
        pendingExternalShiftEnterDemotion = true
        needsDemotedShiftEnterRevalidation = true
      }
    },
    noteCommandBinding(): void {
      validatedRoutingBindingKey = deps.getBindingKey()
      activeHookRoutingSampleAgent = null
      activeHookRoutingSampleBindingKey = null
      lastInconclusiveHookRouting = null
      needsDemotedShiftEnterRevalidation = false
      pendingExternalShiftEnterDemotion = false
    },
    onSettled(outcome: 'agent' | 'shell' | 'inconclusive'): void {
      deps.setPending(false)
      deps.setSettled(outcome !== 'inconclusive')
      const hookSampleAgent = activeHookRoutingSampleAgent
      const hookSampleBindingKey = activeHookRoutingSampleBindingKey
      activeHookRoutingSampleAgent = null
      activeHookRoutingSampleBindingKey = null
      if (outcome !== 'inconclusive') {
        lastInconclusiveHookRouting = null
        needsDemotedShiftEnterRevalidation = false
        pendingExternalShiftEnterDemotion = false
        return
      }
      if (hookSampleAgent && hookSampleBindingKey === deps.getBindingKey()) {
        lastInconclusiveHookRouting = { agent: hookSampleAgent, at: now() }
      }
      const foreground = deps.getForeground()
      if (foreground?.routingConfirmationPending !== true) {
        return
      }
      deps.setForeground({
        agent: foreground.agent,
        agentEvidence: foreground.agentEvidence,
        routingRevoked: true,
        shellForeground: foreground.shellForeground
      })
    },
    sample(forceRoutingConfirmation = false): void {
      const bindingKey = deps.getBindingKey()
      let foreground = deps.getForeground()
      // Invalidate inherited trust, pending capability, or shell proof once per newly attached binding.
      if (bindingKey && validatedRoutingBindingKey !== bindingKey) {
        validatedRoutingBindingKey = bindingKey
        activeHookRoutingSampleAgent = null
        activeHookRoutingSampleBindingKey = null
        lastInconclusiveHookRouting = null
        deps.setSettled(false)
        // Revalidating a demoted remote Windows Shift+Enter binding prevents Pi from falling back to ESC CR.
        needsDemotedShiftEnterRevalidation =
          pendingExternalShiftEnterDemotion ||
          ((foreground?.routingTrusted === true ||
            foreground?.routingConfirmationPending === true) &&
            agentUsesWindowsShiftEnterCsiURouting(foreground.agent))
        pendingExternalShiftEnterDemotion = false
        const demoted = demoteInheritedForegroundEntry(foreground)
        if (demoted) {
          deps.setForeground(demoted)
          foreground = demoted
        }
      }
      if (!deps.isVisible() || deps.isPending()) {
        return
      }
      // Reattached display identity lacks routing authority; only fresh evidence can suppress confirmation.
      if (foreground?.agent && foreground.routingTrusted === true) {
        return
      }
      const hasLiveHook = deps.hasLiveHookAgentIcon()
      const hookAgent = deps.getHookAgent()
      const isLocalWinConpty = deps.isLocalWindowsConpty()
      const cooldownAgent = hookAgent ?? foreground?.agent ?? null
      const inInconclusiveCooldown = isHookRoutingCooldownActive(
        lastInconclusiveHookRouting,
        cooldownAgent,
        now()
      )
      const hookNeedsWindowsConptyRouting =
        isLocalWinConpty &&
        hasLiveHook &&
        agentUsesWindowsConptyCsiURouting(hookAgent) &&
        !inInconclusiveCooldown
      const allowDemotedShiftEnterRevalidation =
        needsDemotedShiftEnterRevalidation && !inInconclusiveCooldown
      const bypassLiveHookForRouting =
        hookNeedsWindowsConptyRouting || allowDemotedShiftEnterRevalidation
      if (deps.isSettled() && !bypassLiveHookForRouting) {
        return
      }
      if (
        shouldSkipVisibleForegroundSamplingForLiveHook({
          forceRoutingConfirmation,
          hasLiveHookAgentIcon: hasLiveHook,
          hookAgent,
          isLocalWindowsConpty: isLocalWinConpty,
          allowDemotedShiftEnterRevalidation,
          inInconclusiveCooldown
        })
      ) {
        return
      }
      if (foreground?.shellForeground) {
        return
      }
      const trackingAgent = bypassLiveHookForRouting ? cooldownAgent : null
      activeHookRoutingSampleAgent = trackingAgent
      activeHookRoutingSampleBindingKey = trackingAgent ? bindingKey : null
      const started = deps.onVisiblePtyBound(deps.expectsLaunchAgent())
      deps.setPending(started)
      if (!started) {
        activeHookRoutingSampleAgent = null
        activeHookRoutingSampleBindingKey = null
      }
    }
  }
}
