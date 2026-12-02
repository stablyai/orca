import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { WSL_HOOK_FS_METHODS } from '../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import {
  isWslClaudeHookAgent,
  WSL_CLAUDE_HOOK_FILES,
  type WslClaudeHookAgent
} from '../../../shared/agent-hook-listener/configuration/wsl-claude-hook-config'
import { wslHookRelayStateKey } from './wsl-hook-relay-state-key'
import type { WslRelayDistroState } from './wsl-hook-relay-state'

function isHookFilesResult(
  value: unknown
): value is { ok: true; pathsWithHooks: string[] } | { ok: false; message: string } {
  if (!value || typeof value !== 'object' || !('ok' in value)) {
    return false
  }
  return value.ok === true
    ? 'pathsWithHooks' in value &&
        Array.isArray(value.pathsWithHooks) &&
        value.pathsWithHooks.every((path) => typeof path === 'string')
    : value.ok === false && 'message' in value && typeof value.message === 'string'
}

type Guest = { distro: string; home: string }
type GuestHook = Guest & { agent: WslClaudeHookAgent; removeFailed?: true }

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

  noteInstall(hook: Guest & { agent: AgentHookTarget }): void {
    if (isWslClaudeHookAgent(hook.agent)) {
      const target = { ...hook, agent: hook.agent }
      this.knownHooks.set(hookKey(target), target)
    }
  }

  async access(
    states: ReadonlyMap<string, WslRelayDistroState>,
    agents: readonly AgentHookTarget[],
    remove: boolean
  ): Promise<AgentHookInstallStatus[]> {
    if (agents.length === 0 || (states.size === 0 && this.knownHooks.size === 0)) {
      return []
    }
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
        if (isWslClaudeHookAgent(agent)) {
          const hook = { distro: state.distro, home: state.guestHome, agent }
          const key = hookKey(hook)
          if (!targets.has(key)) {
            targets.set(key, hook)
          }
        }
      }
    }
    return await Promise.all(
      [...targets.values()].map((hook) => this.accessGuest(states, hook, remove))
    )
  }

  private async accessGuest(
    states: ReadonlyMap<string, WslRelayDistroState>,
    hook: GuestHook,
    remove: boolean
  ): Promise<AgentHookInstallStatus> {
    const key = hookKey(hook)
    let status: AgentHookInstallStatus
    const state = states.get(wslHookRelayStateKey(hook.distro))
    const mux = state?.guestHome === hook.home ? state.mux : undefined
    if (!state || !mux || mux.isDisposed()) {
      status = unavailableGuestStatus(hook)
    } else {
      const configPath = `${hook.home}/${WSL_CLAUDE_HOOK_FILES[hook.agent][0]}/settings.json`
      try {
        // A decline already fenced later installs. Wait for a writer admitted before that decline.
        if (remove) {
          await state.installation?.catch(() => undefined)
        }
        if (state.mux !== mux || mux.isDisposed()) {
          status = unavailableGuestStatus(hook)
        } else {
          const result = await mux.request(WSL_HOOK_FS_METHODS.claudeHooks, {
            distro: hook.distro,
            agent: hook.agent,
            remove
          })
          if (!isHookFilesResult(result)) {
            throw new Error('Invalid WSL hook settings response')
          }
          if (!result.ok) {
            throw new Error(result.message)
          }
          const { pathsWithHooks } = result
          const present = pathsWithHooks.length > 0
          status = {
            agent: hook.agent,
            configPath: pathsWithHooks[0] ?? configPath,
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
                configPath: configPath,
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
