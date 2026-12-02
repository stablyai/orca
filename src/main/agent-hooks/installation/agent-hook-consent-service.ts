import { homedir } from 'node:os'
import { isAbsolute, relative, sep } from 'node:path'
import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  isAgentHookTarget,
  readAgentHookConsent,
  withAgentHookConsent,
  withoutAgentHookConsent,
  isAgentHookInstallFailure,
  type AgentHookConsent,
  type AgentHookConsentDecision
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { MANAGED_AGENT_HOOK_TARGETS } from '../../../shared/agent-hook-listener/configuration/managed-agent-hook-targets'
import {
  isAgentStatusHooksEnabled,
  isAgentStatusHooksEnabledForAgent
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { isTuiAgentEnabled } from '../../../shared/agent-launch/catalog/tui-agent-selection'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { AgentHookConsentOffer } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent-offer'
import { adoptPresentAgentHooks } from './agent-hook-consent-adoption'
import { readManagedAgentHookStatusesOffMain } from './managed-agent-hook-status-reads'
import { recordManagedHookInstallFailure } from './install-telemetry'
import { installManagedAgentHooks, removeManagedAgentHooks } from './managed-agent-hook-controls'

export type ConsentServiceStore = {
  getSettings: () => Partial<
    Pick<
      GlobalSettings,
      'agentStatusHooksEnabled' | 'agentHookConsent' | 'disabledTuiAgents' | 'codexManagedAccounts'
    >
  >
  updateSettings: (
    updates: Partial<GlobalSettings>,
    options?: { notifyListeners?: boolean }
  ) => unknown
}

const NO_OFFER: AgentHookConsentOffer = { ask: false, agents: [], configPath: '' }

function shortHomePath(path: string): string {
  if (!isAbsolute(path)) {
    return path
  }
  const homeRelative = relative(homedir(), path)
  return homeRelative &&
    homeRelative !== '..' &&
    !homeRelative.startsWith(`..${sep}`) &&
    !isAbsolute(homeRelative)
    ? `~${sep}${homeRelative}`
    : path
}

export function createAgentHookConsentService(
  store: ConsentServiceStore,
  options: { shouldHydrateShellPath: boolean }
) {
  const writeConsent = (agentHookConsent: AgentHookConsent): void => {
    store.updateSettings({ agentHookConsent }, { notifyListeners: true })
  }

  /** Whether to ask about `agent`, plus the other undecided agents; the renderer keeps those it detected. */
  async function resolveOffer(agent: string): Promise<AgentHookConsentOffer> {
    const settings = store.getSettings()
    if (!isAgentHookTarget(agent) || !isAgentStatusHooksEnabled(settings)) {
      return NO_OFFER
    }
    // Why re-check here: a restored pane can appear before startup's adoption pass has run.
    // Only this agent's config: startup adoption covers the rest.
    // A reader that couldn't answer rejects, so the card's queue retries instead of asking blind.
    const own = await readManagedAgentHookStatusesOffMain([agent], { rejectUnknown: true })
    adoptPresentAgentHooks({ getSettings: () => store.getSettings(), writeConsent }, own)
    const current = store.getSettings()
    if (readAgentHookConsent(current, agent) !== null) {
      return NO_OFFER
    }
    const others = MANAGED_AGENT_HOOK_TARGETS.filter(
      (target) =>
        target.agent !== agent &&
        readAgentHookConsent(current, target.agent) === null &&
        isTuiAgentEnabled(target.tuiAgent, current.disabledTuiAgents)
    ).map((target) => target.agent)
    const configPath = own[0]?.configPath ?? ''
    return { ask: true, agents: [agent, ...others], configPath: shortHomePath(configPath) }
  }

  async function removeAgentHooks(
    agents: readonly AgentHookTarget[]
  ): Promise<AgentHookInstallStatus[]> {
    // Always attempt removal so a retry after a failed removal still cleans up.
    const accounts = store.getSettings().codexManagedAccounts ?? []
    const statuses = await removeManagedAgentHooks({ agents: [...agents] })
    const failedAccounts =
      agents.includes('codex') && accounts.length
        ? await import('../../codex/hooks/installation/codex-saved-account-hook-removal').then(
            ({ removeSavedHostCodexAccountHooks }) => removeSavedHostCodexAccountHooks(accounts)
          )
        : []
    const failedGuests =
      process.platform === 'win32'
        ? await import('../wsl-relay/wsl-guest-hook-removal').then(
            ({ removeRunningWslGuestHooks }) => removeRunningWslGuestHooks(agents, accounts)
          )
        : new Set<AgentHookTarget>()
    return statuses.map((status) => {
      if (status.state === 'error') {
        return status
      }
      if (status.agent === 'codex' && failedAccounts.length) {
        return {
          ...status,
          configPath: shortHomePath(failedAccounts[0]),
          state: 'error',
          detail: 'Could not remove hooks from every saved Codex account.'
        }
      }
      if (failedGuests.has(status.agent)) {
        return {
          ...status,
          state: 'error',
          detail: 'Could not remove hooks from every running WSL distro.'
        }
      }
      return status
    })
  }

  /** Granting installs right away and keeps consent only where the install worked; declining removes Orca's hooks. */
  async function applyDecision(
    agents: readonly AgentHookTarget[],
    decision: AgentHookConsentDecision
  ): Promise<AgentHookInstallStatus[]> {
    writeConsent(withAgentHookConsent(store.getSettings().agentHookConsent, agents, decision))
    if (decision === 'declined') {
      const remove = () => removeAgentHooks(agents)
      if (!agents.includes('codex')) {
        return remove()
      }
      const { withCodexTrustGrantLedgerCleanup } =
        await import('../../codex/trust/grants/codex-trust-grant-ledger')
      return withCodexTrustGrantLedgerCleanup(remove)
    }
    const statuses = await installManagedAgentHooks(store.getSettings(), {
      agents,
      userInitiated: true,
      shouldHydrateShellPath: options.shouldHydrateShellPath,
      onInstallError: recordManagedHookInstallFailure,
      // Live check: the global switch or this consent can change while the install runs.
      shouldContinue: (agent) => isAgentStatusHooksEnabledForAgent(store.getSettings(), agent)
    })
    const consent = store.getSettings().agentHookConsent
    const failed = statuses
      .filter(
        (status) => isAgentHookInstallFailure(status) && consent?.[status.agent] === 'granted'
      )
      .map((status) => status.agent)
    if (failed.length > 0) {
      writeConsent(withoutAgentHookConsent(consent, failed))
    }
    const missingPaths = statuses
      .filter((status) => isAgentHookInstallFailure(status) && !status.configPath)
      .map((status) => status.agent)
    const probed =
      missingPaths.length > 0 ? await readManagedAgentHookStatusesOffMain(missingPaths) : []
    const fallbackPaths = new Map(probed.map(({ agent, configPath }) => [agent, configPath]))
    return statuses.map((status) => {
      if (!isAgentHookInstallFailure(status)) {
        return status
      }
      const configPath = status.configPath || fallbackPaths.get(status.agent) || ''
      return { ...status, configPath: shortHomePath(configPath) }
    })
  }

  // Why serialize: a decline must never be overtaken by an install still in flight.
  let queue: Promise<unknown> = Promise.resolve()
  function decide(
    agents: readonly AgentHookTarget[],
    decision: AgentHookConsentDecision
  ): Promise<AgentHookInstallStatus[]> {
    const next = queue.then(
      () => applyDecision(agents, decision),
      () => applyDecision(agents, decision)
    )
    queue = next.catch(() => undefined)
    return next
  }

  // Only the agents asked about.
  const statuses = (agents: readonly AgentHookTarget[]): Promise<AgentHookInstallStatus[]> =>
    agents.length === 0 ? Promise.resolve([]) : readManagedAgentHookStatusesOffMain(agents)
  return { resolveOffer, decide, statuses }
}
