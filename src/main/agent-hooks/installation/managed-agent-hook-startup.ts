import {
  isAgentStatusHooksEnabled,
  isAgentStatusHooksEnabledForAgent
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import {
  readAgentHookConsent,
  withUnaskedAgentsGranted,
  type AgentHookConsent
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  AGENT_HOOK_TARGETS,
  type AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { recordManagedHookInstallFailure } from './install-telemetry'
import type { installManagedAgentHooks } from './managed-agent-hook-controls'
import {
  beginRemoteAgentHookInstallNotice,
  createRemoteAgentHookInstallNoticeSource,
  type RemoteAgentHookInstallNoticeSource
} from './remote-agent-hook-install-notice'

export type StartRemoteAgentHookInstall = () => RemoteAgentHookInstallNoticeSource

type StartupHookSettings = NonNullable<Parameters<typeof installManagedAgentHooks>[0]>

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
): StartRemoteAgentHookInstall | undefined {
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

export function reconcileStartupManagedAgentHooks(
  host: StartupHookHost,
  notice?: {
    candidates: readonly AgentHookTarget[]
    installed: (agents: AgentHookTarget[]) => void
  }
): Promise<void> {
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
      const absent = new Set<AgentHookTarget>()
      if (notice) {
        // A failed or partial pre-install read cannot establish that Undo is safe.
        const settings = host.getSettings()
        for (const status of statuses) {
          if (
            status.state === 'not_installed' &&
            !status.managedHooksPresent &&
            notice.candidates.includes(status.agent) &&
            isAgentStatusHooksEnabledForAgent(settings, status.agent)
          ) {
            absent.add(status.agent)
          }
        }
        if (absent.has('claude') || absent.has('openclaude')) {
          const { hasPriorManagedHookConfiguration } =
            await import('../../claude/hooks/prior-managed-hook-configuration')
          for (const agent of ['claude', 'openclaude'] as const) {
            if (
              absent.has(agent) &&
              (await hasPriorManagedHookConfiguration(agent).catch(() => true))
            ) {
              absent.delete(agent)
            }
          }
        }
      }
      // Repairs only granted agents; undecided ones wait for the user's answer on the card.
      const results = await controls.installManagedAgentHooks(host.getSettings(), {
        shouldHydrateShellPath: host.shouldHydrateShellPath,
        onInstallError: recordManagedHookInstallFailure,
        shouldContinue: (agent) =>
          !host.isQuitting() && isAgentStatusHooksEnabledForAgent(host.getSettings(), agent)
      })
      if (notice) {
        notice.installed(
          results
            .filter(
              (status) =>
                status.state === 'installed' &&
                status.managedHooksPresent &&
                absent.has(status.agent) &&
                isAgentStatusHooksEnabledForAgent(host.getSettings(), status.agent)
            )
            .map((status) => status.agent)
        )
      }
    })
    .catch((error: unknown) =>
      console.warn('[agent-hooks] failed to reconcile managed hooks on startup:', error)
    )
}

function createRemoteManagedAgentHookInstaller(
  host: StartupHookHost,
  startup: Promise<void>
): StartRemoteAgentHookInstall {
  let scheduled: RemoteAgentHookInstallNoticeSource | undefined
  return () => {
    if (scheduled) {
      return scheduled
    }
    const { source, publish } = createRemoteAgentHookInstallNoticeSource()
    scheduled = source
    // Let the authenticated connection finish before doing any settings or agent setup work.
    void new Promise<void>((resolve) => setImmediate(resolve))
      .then(() => startup)
      .then(async () => {
        if (host.isQuitting()) {
          return undefined
        }
        const settings = host.getSettings()
        const unasked = AGENT_HOOK_TARGETS.filter(
          (agent) => readAgentHookConsent(settings, agent) === null
        )
        if (unasked.length === 0) {
          return undefined
        }
        const finishNotice = beginRemoteAgentHookInstallNotice(unasked)
        let added: AgentHookTarget[] = []
        await reconcileStartupManagedAgentHooks(
          { ...host, grantUnasked: true },
          { candidates: unasked, installed: (agents) => (added = agents) }
        )
        return finishNotice(added)
      })
      .then(publish)
      .catch((error: unknown) => {
        console.warn('[agent-hooks] failed to grant hooks for a remote connection:', error)
        publish(undefined)
      })
    return scheduled
  }
}
