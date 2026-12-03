import {
  isAgentStatusHooksEnabled,
  isAgentStatusHooksEnabledForAgent
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import {
  readAgentHookConsent,
  withAgentHookConsent,
  withUnaskedAgentsGranted,
  type AgentHookConsent
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { AGENT_HOOK_TARGETS } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { recordManagedHookInstallFailure } from './install-telemetry'
import type { installManagedAgentHooks } from './managed-agent-hook-controls'

type StartupHookSettings = NonNullable<Parameters<typeof installManagedAgentHooks>[0]> &
  Pick<GlobalSettings, 'agentHookDismissed'>

type StartupHookHost = {
  getSettings: () => StartupHookSettings
  writeConsent: (consent: AgentHookConsent) => void
  isQuitting: () => boolean
  shouldHydrateShellPath: boolean
  /** A server (orcad) has no card to ask, so it keeps installing every agent as it did before consent. */
  grantUnasked?: boolean
}

export function startHostManagedAgentHooks(
  store: {
    getSettings: () => StartupHookSettings
    updateSettings: (
      updates: { agentHookConsent: AgentHookConsent },
      options: { notifyListeners: true }
    ) => unknown
  },
  {
    startAfter,
    ...options
  }: Omit<StartupHookHost, 'getSettings' | 'writeConsent'> & {
    startAfter?: Promise<void>
  }
): (() => void) | undefined {
  const host: StartupHookHost = {
    ...options,
    getSettings: () => store.getSettings(),
    writeConsent: (agentHookConsent) =>
      store.updateSettings({ agentHookConsent }, { notifyListeners: true })
  }
  const startup = startAfter
    ? startAfter.then(() => reconcileStartupManagedAgentHooks(host))
    : reconcileStartupManagedAgentHooks(host)
  return host.grantUnasked ? undefined : createRemoteManagedAgentHookInstaller(host, startup)
}

export function reconcileStartupManagedAgentHooks(host: StartupHookHost): Promise<void> {
  // Before the switch check: a server whose hooks are off today must still install once they're turned on.
  if (host.grantUnasked) {
    host.writeConsent(withUnaskedAgentsGranted(host.getSettings().agentHookConsent))
  }
  if (!isAgentStatusHooksEnabled(host.getSettings())) {
    return Promise.resolve()
  }
  // Why lazy: the installers for every agent stay off the cold-boot module graph (#51052).
  // Resolves when the pass ends (never rejects), so callers may ignore it and tests may await it.
  return Promise.all([
    import('./managed-agent-hook-controls'),
    import('./agent-hook-consent-adoption'),
    import('./managed-agent-hook-status-reads')
  ])
    .then(async ([controls, adoption, reads]) => {
      const statuses = host.isQuitting() ? [] : await reads.readManagedAgentHookStatusesOffMain()
      if (host.isQuitting()) {
        return
      }
      adoption.adoptPresentAgentHooks(host, statuses)
      // Repairs only granted agents; undecided ones wait for the user's answer on the card.
      await controls.installManagedAgentHooks(host.getSettings(), {
        shouldHydrateShellPath: host.shouldHydrateShellPath,
        onInstallError: recordManagedHookInstallFailure,
        shouldContinue: (agent) =>
          !host.isQuitting() && isAgentStatusHooksEnabledForAgent(host.getSettings(), agent)
      })
    })
    .catch((error: unknown) =>
      console.warn('[agent-hooks] failed to reconcile managed hooks on startup:', error)
    )
}

function createRemoteManagedAgentHookInstaller(
  host: StartupHookHost,
  startup: Promise<void>
): () => void {
  let scheduled = false
  return () => {
    if (scheduled) {
      return
    }
    scheduled = true
    // Let the authenticated connection finish before doing any settings or agent setup work.
    setImmediate(() => {
      void startup
        .then(() => {
          if (host.isQuitting()) {
            return undefined
          }
          const settings = host.getSettings()
          const unasked = AGENT_HOOK_TARGETS.filter(
            (agent) =>
              readAgentHookConsent(settings, agent) === null &&
              settings.agentHookDismissed?.[agent] !== true
          )
          if (unasked.length > 0) {
            host.writeConsent(withAgentHookConsent(settings.agentHookConsent, unasked, 'granted'))
            return reconcileStartupManagedAgentHooks(host)
          }
          return undefined
        })
        .catch((error: unknown) => {
          console.warn('[agent-hooks] failed to grant hooks for a remote connection:', error)
        })
    })
  }
}
