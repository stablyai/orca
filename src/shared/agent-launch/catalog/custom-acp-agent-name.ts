export type CustomAcpAgentNameSettings = {
  /** The user's name for the Custom ACP agent; absent, the one it last reported, then the catalog's. */
  customAcpAgentName?: string
  /** The name the agent's ACP `initialize` last reported (`agentInfo`). */
  customAcpAgentReportedName?: string
}

// Labels are read where no settings are at hand, so each process keeps the current name here.
let current: string | null = null

/** The user's name for the Custom ACP agent, else the one it reported; null keeps the catalog's. */
export function resolveCustomAcpAgentName(
  settings: CustomAcpAgentNameSettings | null | undefined
): string | null {
  return (
    settings?.customAcpAgentName?.trim() || settings?.customAcpAgentReportedName?.trim() || null
  )
}

export function applyCustomAcpAgentName(
  settings: CustomAcpAgentNameSettings | null | undefined
): void {
  current = resolveCustomAcpAgentName(settings)
}

export function customAcpAgentName(): string | null {
  return current
}
