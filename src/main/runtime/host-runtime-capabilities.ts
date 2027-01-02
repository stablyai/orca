import type { Store } from '../persistence/loading-store/store'
import { getDesktopCoreOwner } from '#shared/backend/desktop-core-owner-switch'

export const AGENT_CLI_AUTO_UPDATE_CAPABILITY = 'agent-cli-auto-update.v1'
export function supportsAgentCliAutoUpdate(platform = process.platform): boolean {
  return (
    (platform === 'darwin' || platform === 'linux') &&
    (getDesktopCoreOwner() === 'main' || desktopOwner !== undefined)
  )
}

export function cliCapabilityMask(consent: boolean, auto: boolean) {
  return (consent && auto ? 1 << 29 : 0) | (consent ? 1 << 28 : 0) | (auto ? 1 << 27 : 0)
}

export function cliRuntimeCapabilities(consent: boolean, auto: boolean): string[] {
  return [
    ...(consent && auto ? ['agent-cli-receipts.v1'] : []),
    ...(consent ? [AGENT_CLI_CONSENT_CAPABILITY] : []),
    ...(auto ? [AGENT_CLI_AUTO_UPDATE_CAPABILITY] : [])
  ]
}

export const AGENT_CLI_CONSENT_CAPABILITY = 'agent-cli-consent.v1'
export type AgentCliConsentOwner = { store: Store; active: boolean }
const consentOwners = new WeakMap<object, AgentCliConsentOwner>()

let desktopOwner: AgentCliConsentOwner | undefined

export function registerAgentCliConsent(runtime: object, store: Store, desktopCore = false): void {
  unregisterAgentCliConsent(runtime)
  const owner = { store, active: true }
  consentOwners.set(runtime, owner)
  if (desktopCore) {
    desktopOwner = owner
  }
}

export function unregisterAgentCliConsent(runtime: object): void {
  const owner = consentOwners.get(runtime)
  if (owner) {
    if (desktopOwner === owner) {
      desktopOwner = undefined
    }
    owner.active = false
    consentOwners.delete(runtime)
  }
}

export function agentCliConsentOwner(runtime: object) {
  const owner = consentOwners.get(runtime)
  const store = owner?.store
  return store &&
    typeof store.updateSettingsAndFlush === 'function' &&
    typeof store.onSettingsChanged === 'function'
    ? owner
    : undefined
}
