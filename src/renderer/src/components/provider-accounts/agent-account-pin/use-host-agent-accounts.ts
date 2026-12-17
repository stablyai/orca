import { useEffect, useState } from 'react'
import { useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { translate } from '@/i18n/i18n'
import {
  fetchProviderAccountsSnapshot,
  type ProviderAccountsSnapshot
} from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import {
  readOwnerAccounts,
  subscribeOwnerAccounts
} from '@/runtime/provider-accounts/observations/owner-accounts-stream'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { wslHostDistroForTarget } from '@/runtime/provider-accounts/ownership/wsl-host-account-owner'
import { getCodexAccountDisplayLabel } from '../../../../../shared/agent-accounts/codex-account-display-label'
import {
  SYSTEM_DEFAULT_ACCOUNT_PIN,
  type AgentAccountPinAgent
} from '../../../../../shared/agent-accounts/agent-account-pin'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { parseWslUncPath } from '../../../../../shared/file-access/wsl-paths'
import { PROJECT_AGENT_ACCOUNT_PIN_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/account-runtime-capabilities'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export type AgentAccountChoice = { id: string; label: string }

/** The saved accounts a project or workspace on this host can pin, and the one selected there. */
export type HostAgentAccounts = { choices: AgentAccountChoice[]; activeLabel: string | null }

/** What a pin menu lists: the host's own login first, then its saved accounts. Callers hide the
 *  menu when there are no saved accounts and no pin to recover, since System default is then the
 *  only choice. */
export function agentAccountPinChoices(accounts: HostAgentAccounts): AgentAccountChoice[] {
  return [
    {
      id: SYSTEM_DEFAULT_ACCOUNT_PIN,
      label: translate('accounts.pin.systemDefault', 'System default')
    },
    ...accounts.choices
  ]
}

/** Where a project or workspace runs its agents. Null when pins cannot apply there: SSH hosts run
 *  their own sign-in, and WSL sessions follow their distro's selection. */
function pinHostTarget(hostId: ExecutionHostId, path: string): RuntimeClientTarget | null {
  if (hostId === 'local') {
    return parseWslUncPath(path) ? null : { kind: 'local' }
  }
  return hostId.startsWith('runtime:')
    ? { kind: 'environment', environmentId: hostId.slice('runtime:'.length) }
    : null
}

/** The host's own Claude or Codex accounts that a pin there can name, kept current while mounted. */
export function useHostAgentAccounts(
  agent: AgentAccountPinAgent | null,
  host: { hostId: ExecutionHostId; path: string } | null
): HostAgentAccounts | null {
  const target = host ? pinHostTarget(host.hostId, host.path) : null
  // A WSL host's orcad runs in a distro, whose sessions follow that distro's selection.
  const wslHost = useAppStoreKey('runtimeEnvironments', (environments) =>
    target ? wslHostDistroForTarget(target, environments) !== null : false
  )
  const environmentId = target?.kind === 'environment' ? target.environmentId : null
  const usable = Boolean(agent && target && !wslHost)
  const key = JSON.stringify([agent, usable, environmentId])
  // This computer publishes no account events, but its usage refreshes after every switch.
  const localUsage = useAppStoreKeyWhen(usable && !environmentId, 'rateLimits', (r) => r, null)
  const [loaded, setLoaded] = useState<{ key: string; accounts: HostAgentAccounts | null } | null>(
    null
  )
  useEffect(() => {
    if (!agent || !usable) {
      return
    }
    let current = true
    const show = (snapshot: ProviderAccountsSnapshot | null): void => {
      if (!current) {
        return
      }
      const accounts =
        !snapshot || snapshot.failedProviders?.includes(agent)
          ? null
          : agent === 'claude'
            ? claudeHostAccounts(snapshot.claude)
            : codexHostAccounts(snapshot.codex)
      setLoaded({ key, accounts })
    }
    if (!environmentId) {
      fetchProviderAccountsSnapshot({ kind: 'local' }).then(show, () => show(null))
      return () => {
        current = false
      }
    }
    let unsubscribe: (() => void) | null = null
    // An older remote host strips the pin, so it would look saved and do nothing.
    runtimeEnvironmentSupportsCapability(
      environmentId,
      PROJECT_AGENT_ACCOUNT_PIN_RUNTIME_CAPABILITY
    )
      .then((supported) => {
        if (!current) {
          return
        }
        if (!supported) {
          show(null)
          return
        }
        const read = (): void => {
          const state = readOwnerAccounts(environmentId)
          if (state?.snapshot || state?.failure) {
            show(state.snapshot)
          }
        }
        unsubscribe = subscribeOwnerAccounts(environmentId, read)
        read()
      })
      .catch(() => show(null))
    return () => {
      current = false
      unsubscribe?.()
    }
  }, [agent, usable, environmentId, key, localUsage])
  return usable && loaded?.key === key ? loaded.accounts : null
}

type ClaudeState = Awaited<ReturnType<typeof fetchProviderAccountsSnapshot>>['claude']
type CodexState = Awaited<ReturnType<typeof fetchProviderAccountsSnapshot>>['codex']

function claudeHostAccounts(state: ClaudeState): HostAgentAccounts {
  const accounts = state.accounts.filter((account) => account.managedAuthRuntime !== 'wsl')
  const activeId = state.activeAccountIdsByRuntime?.host ?? state.activeAccountId
  const choices = accounts.map((account) => ({
    id: account.id,
    label: account.displayName?.trim() || account.email
  }))
  return { choices, activeLabel: choices.find((choice) => choice.id === activeId)?.label ?? null }
}

function codexHostAccounts(state: CodexState): HostAgentAccounts {
  const accounts = state.accounts.filter((account) => account.managedHomeRuntime !== 'wsl')
  const activeId = state.activeAccountIdsByRuntime?.host ?? state.activeAccountId
  const choices = accounts.map((account) => ({
    id: account.id,
    label: getCodexAccountDisplayLabel(account, accounts)
  }))
  return { choices, activeLabel: choices.find((choice) => choice.id === activeId)?.label ?? null }
}
