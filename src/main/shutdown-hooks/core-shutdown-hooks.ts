import type { AgentSessionResumeTrigger } from '#shared/agent-session/lifecycle/resume/agent-session-resume-marker'

// Subsystems register teardown callbacks when their lazy modules load so quit never pulls unused
// domains (bots, connector-cloud/telegram, google-setup, provider-relay, structured-agent-session)
// into the boot bundle or loads them during shutdown.

let botToolRelayClose: (() => void) | null = null
let connectorTurnEventsSettled: (() => Promise<void>) | null = null
let teamBotReportsSettled: (() => Promise<void>) | null = null
let googleSetupRunsSettle: (() => Promise<void>) | null = null
let structuredAgentSessionStop: ((trigger: AgentSessionResumeTrigger) => Promise<void>) | null =
  null
let providerRelayQuitHooks: {
  beginQuit: () => void
  detachesSettled: (shutdown: Promise<unknown>) => Promise<void>
} | null = null

export function registerBotToolRelayClose(handler: () => void): void {
  botToolRelayClose = handler
}

export function closeRegisteredBotToolRelay(): void {
  botToolRelayClose?.()
}

export function registerConnectorTurnEventsSettled(handler: () => Promise<void>): void {
  connectorTurnEventsSettled = handler
}

export function registerTeamBotReportsSettled(handler: () => Promise<void>): void {
  teamBotReportsSettled = handler
}

/** What still waits for Orca Cloud is on the disk. */
export async function settleRegisteredConnectorFiles(): Promise<void> {
  await Promise.all([connectorTurnEventsSettled?.(), teamBotReportsSettled?.()])
}

export function registerGoogleSetupRunsSettle(handler: () => Promise<void>): void {
  googleSetupRunsSettle = handler
}

export function settleRegisteredGoogleSetupRuns(): Promise<void> {
  return googleSetupRunsSettle ? googleSetupRunsSettle() : Promise.resolve()
}

export function registerStructuredAgentSessionStop(
  handler: (trigger: AgentSessionResumeTrigger) => Promise<void>
): void {
  structuredAgentSessionStop = handler
}

export function stopRegisteredStructuredAgentSessionRuntime(
  trigger: AgentSessionResumeTrigger
): Promise<void> {
  return structuredAgentSessionStop ? structuredAgentSessionStop(trigger) : Promise.resolve()
}

export function registerProviderRelayQuitHooks(hooks: {
  beginQuit: () => void
  detachesSettled: (shutdown: Promise<unknown>) => Promise<void>
}): void {
  providerRelayQuitHooks = hooks
}

export function beginRegisteredProviderRelayQuit(): void {
  providerRelayQuitHooks?.beginQuit()
}

export function registeredProviderRelayDetachesSettled(shutdown: Promise<unknown>): Promise<void> {
  return providerRelayQuitHooks
    ? providerRelayQuitHooks.detachesSettled(shutdown)
    : Promise.resolve()
}
