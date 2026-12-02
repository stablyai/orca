import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { ClaudeHookService } from '../../claude/hook-service'
import { wslHookRelayStateKey } from './wsl-hook-relay-state-key'
import type { WslRelayDistroState } from './wsl-hook-relay-state'

type Guest = { distro: string; home: string }
type GuestHook = Guest & { agent: AgentHookTarget; removeFailed?: true }

function guestKey(guest: Guest): string {
  return JSON.stringify([wslHookRelayStateKey(guest.distro), guest.home])
}

function hookKey(hook: GuestHook): string {
  return JSON.stringify([guestKey(hook), hook.agent])
}

function unavailableGuestStatus(hook: GuestHook): AgentHookInstallStatus {
  return {
    agent: hook.agent,
    configPath: '',
    state: 'error',
    managedHooksPresent: false,
    detail: `Open a terminal in ${hook.distro}, then retry.`
  }
}

/** Remember observed installs for this desktop lifetime, including after a relay goes idle. */
export class WslClaudeHookTargets {
  private readonly knownHooks = new Map<string, GuestHook>()

  noteInstall(hook: GuestHook): void {
    this.knownHooks.set(hookKey(hook), hook)
  }

  async access(
    states: ReadonlyMap<string, WslRelayDistroState>,
    agents: readonly AgentHookTarget[],
    remove: boolean
  ): Promise<AgentHookInstallStatus[]> {
    if (agents.length === 0 || (states.size === 0 && this.knownHooks.size === 0)) {
      return []
    }
    const { REMOTE_CLAUDE_COMPATIBLE_HOOK_SERVICES } =
      await import('../installation/remote-managed-hook-installers')
    const services: Partial<Record<AgentHookTarget, ClaudeHookService>> =
      REMOTE_CLAUDE_COMPATIBLE_HOOK_SERVICES
    const targets = new Map<string, GuestHook>()
    for (const hook of this.knownHooks.values()) {
      if (agents.includes(hook.agent)) {
        targets.set(hookKey(hook), hook)
      }
    }
    for (const state of states.values()) {
      if (!state.guestHome || !state.mux || state.mux.isDisposed()) {
        continue
      }
      for (const agent of agents) {
        if (Object.hasOwn(services, agent)) {
          const hook = { distro: state.distro, home: state.guestHome, agent }
          const key = hookKey(hook)
          if (!targets.has(key)) {
            targets.set(key, hook)
          }
        }
      }
    }
    return await Promise.all(
      [...targets.values()].flatMap((hook) => {
        const service = services[hook.agent]
        return service ? [this.accessGuest(states, hook, service, remove)] : []
      })
    )
  }

  private async accessGuest(
    states: ReadonlyMap<string, WslRelayDistroState>,
    hook: GuestHook,
    service: ClaudeHookService,
    remove: boolean
  ): Promise<AgentHookInstallStatus> {
    const key = hookKey(hook)
    let status: AgentHookInstallStatus
    const state = states.get(wslHookRelayStateKey(hook.distro))
    const mux = state?.guestHome === hook.home ? state.mux : undefined
    if (!state || !mux || mux.isDisposed()) {
      status = unavailableGuestStatus(hook)
    } else {
      const { accessWslClaudeHookFiles } = await import('./wsl-claude-hook-files')
      try {
        // A decline already fenced later installs. Wait for a writer admitted before that decline.
        if (remove) {
          await state.installation?.catch(() => undefined)
        }
        if (state.mux !== mux || mux.isDisposed()) {
          status = unavailableGuestStatus(hook)
        } else {
          const { pathsWithHooks } = await accessWslClaudeHookFiles({
            mux,
            home: hook.home,
            distro: hook.distro,
            service,
            includeProfiles: hook.agent === 'claude',
            remove
          })
          const present = pathsWithHooks.length > 0
          status = {
            agent: hook.agent,
            configPath: pathsWithHooks[0] ?? service.remote.paths(hook.home).configPath,
            additionalConfigPaths: pathsWithHooks.slice(1),
            state: present ? 'installed' : 'not_installed',
            managedHooksPresent: present,
            detail: null
          }
        }
      } catch (error) {
        status =
          state.mux !== mux || mux.isDisposed()
            ? unavailableGuestStatus(hook)
            : {
                agent: hook.agent,
                configPath: service.remote.paths(hook.home).configPath,
                state: 'error',
                managedHooksPresent: false,
                detail: error instanceof Error ? error.message : String(error)
              }
      }
    }
    if (remove) {
      if (status.state === 'error') {
        this.knownHooks.set(key, { ...hook, removeFailed: true })
      } else {
        this.knownHooks.delete(key)
      }
    } else if (status.managedHooksPresent && !this.knownHooks.has(key)) {
      this.knownHooks.set(key, hook)
    }
    const pending = this.knownHooks.get(key)?.removeFailed === true
    return pending
      ? {
          ...status,
          state: 'error',
          detail: status.detail ?? `Hook removal in ${hook.distro} needs to be retried.`
        }
      : status
  }
}

export function withWslHookStatuses(
  local: AgentHookInstallStatus[],
  guest: readonly AgentHookInstallStatus[],
  isDeclined: (agent: AgentHookTarget) => boolean
): AgentHookInstallStatus[] {
  if (guest.length === 0) {
    return local
  }
  return local.map((status) => {
    const matches = guest.filter((other) => other.agent === status.agent)
    const guestError = matches.find((other) => other.state === 'error')
    const installed = matches.find((other) => other.managedHooksPresent)
    if (guestError && isDeclined(status.agent)) {
      return { ...guestError, wslRemovalPending: true }
    }
    if (status.state === 'error' || status.managedHooksPresent) {
      return status
    }
    return installed ?? status
  })
}
