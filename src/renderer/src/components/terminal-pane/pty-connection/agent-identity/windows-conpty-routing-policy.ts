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
  return {
    agent: foreground.agent,
    ...(foreground.agentEvidence ? { agentEvidence: foreground.agentEvidence } : {}),
    shellForeground: false
  }
}

export function shouldSkipVisibleForegroundSamplingForLiveHook(args: {
  forceRoutingConfirmation: boolean
  hasLiveHookAgentIcon: boolean
  hookAgent: string | null | undefined
  isLocalWindowsConpty: boolean
  inInconclusiveCooldown?: boolean
}): boolean {
  if (args.forceRoutingConfirmation || !args.hasLiveHookAgentIcon) {
    return false
  }
  if (args.inInconclusiveCooldown) {
    return true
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
  let lastInconclusiveHookRouting: InconclusiveHookRoutingSample | null = null

  return {
    noteCommandBinding(): void {
      validatedRoutingBindingKey = deps.getBindingKey()
      lastInconclusiveHookRouting = null
    },
    onSettled(outcome: 'agent' | 'shell' | 'inconclusive'): void {
      deps.setPending(false)
      deps.setSettled(outcome !== 'inconclusive')
      const hookSampleAgent = activeHookRoutingSampleAgent
      activeHookRoutingSampleAgent = null
      if (outcome !== 'inconclusive') {
        lastInconclusiveHookRouting = null
        return
      }
      if (hookSampleAgent) {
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
        lastInconclusiveHookRouting = null
        deps.setSettled(false)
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
      const inInconclusiveCooldown = isHookRoutingCooldownActive(
        lastInconclusiveHookRouting,
        hookAgent,
        now()
      )
      const hookNeedsWindowsConptyRouting =
        isLocalWinConpty &&
        hasLiveHook &&
        agentUsesWindowsConptyCsiURouting(hookAgent) &&
        !inInconclusiveCooldown
      if (deps.isSettled() && !hookNeedsWindowsConptyRouting) {
        return
      }
      if (
        shouldSkipVisibleForegroundSamplingForLiveHook({
          forceRoutingConfirmation,
          hasLiveHookAgentIcon: hasLiveHook,
          hookAgent,
          isLocalWindowsConpty: isLocalWinConpty,
          inInconclusiveCooldown
        })
      ) {
        return
      }
      if (foreground?.shellForeground) {
        return
      }
      activeHookRoutingSampleAgent = hookNeedsWindowsConptyRouting ? hookAgent : null
      const started = deps.onVisiblePtyBound(deps.expectsLaunchAgent())
      deps.setPending(started)
      if (!started) {
        activeHookRoutingSampleAgent = null
      }
    }
  }
}
