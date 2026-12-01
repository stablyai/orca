import type { PaneForegroundAgentEntry } from '../slices/agent-status/pane-authority/pane-foreground-agent'

export function paneKeyTabId(paneKey: string): string | null {
  const separator = paneKey.indexOf(':')
  return separator > 0 ? paneKey.slice(0, separator) : null
}

export function samePaneForegroundAgentEntry(
  a: PaneForegroundAgentEntry | null | undefined,
  b: PaneForegroundAgentEntry | null | undefined
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b) {
    return false
  }
  return (
    a.agent === b.agent &&
    a.agentEvidence === b.agentEvidence &&
    a.routingTrusted === b.routingTrusted &&
    a.routingRevoked === b.routingRevoked &&
    a.routingConfirmationPending === b.routingConfirmationPending &&
    a.shellForeground === b.shellForeground
  )
}

/** True when display/status-relevant fields match (ignoring keystroke routing confirmation churn). */
export function samePaneForegroundAgentIdentity(
  a: PaneForegroundAgentEntry | null | undefined,
  b: PaneForegroundAgentEntry | null | undefined
): boolean {
  if (a === b) {
    return true
  }
  return (
    (a?.agent ?? null) === (b?.agent ?? null) &&
    a?.agentEvidence === b?.agentEvidence &&
    Boolean(a?.shellForeground) === Boolean(b?.shellForeground)
  )
}
