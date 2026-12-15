import {
  resolveClaudeAccountRef,
  type ResolvedLaunchAccount
} from '../../../shared/agent-accounts/launch-account-ref'
import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { isHostAccount, launchAccountCandidates } from './launch-account-candidates'
import type { ManagedAccountDisplayNames } from '../../../shared/agent-accounts/managed-account-display-names'
import { PLUGIN_HOOK_SPECS } from '../../../shared/plugins/events/plugin-hook-payloads'
import {
  PluginHookDeniedError,
  pluginHookWanted,
  runPluginHook
} from '../../plugins/hooks/plugin-hook-dispatch'

export type LaunchAccountRequest = {
  agent: string
  workspaceId: string | null
}

export type LaunchAccountSettings = {
  claudeManagedAccounts?: readonly ClaudeManagedAccount[]
  managedAccountDisplayNames?: ManagedAccountDisplayNames
} & Partial<
  Pick<GlobalSettings, 'activeClaudeManagedAccountId' | 'activeClaudeManagedAccountIdsByRuntime'>
>

/** A plugin asked for an account that matches no saved account, or more than one. */
export class LaunchAccountRefusedError extends Error {
  constructor(readonly ref: string) {
    super(
      `The plugin account "${ref}" matches no saved account, or more than one. The launch was refused rather than run on another account. Fix the plugin, or have it answer with "system" or a saved account's id.`
    )
    this.name = 'LaunchAccountRefusedError'
  }
}

/**
 * The account one launch should run under, or null to follow the host's selection.
 * Only a plugin's `agent.account.resolve` answer requests an account; with no plugin, or no answer,
 * the host's selection applies. An answer that matches no saved account, or two, throws
 * `LaunchAccountRefusedError` rather than guess. A plugin that must refuse says so with `{ deny }`,
 * which throws too.
 */
export async function resolveLaunchAccount(
  request: LaunchAccountRequest,
  settings: LaunchAccountSettings,
  /** Read after the hook answers: the hook may wait while an account is removed, so the answer is
   *  checked against the roster as it is then, not the snapshot the hook was shown. */
  currentSettings: () => LaunchAccountSettings = () => settings
): Promise<ResolvedLaunchAccount | null> {
  if (!pluginHookWanted('agent.account.resolve')) {
    return null
  }
  let ref: string | undefined
  try {
    const accounts = launchAccountCandidates(settings.claudeManagedAccounts ?? [], settings)
    const repoId = request.workspaceId?.includes('::')
      ? request.workspaceId.split('::')[0]
      : undefined
    const decided = await runPluginHook(
      'agent.account.resolve',
      PLUGIN_HOOK_SPECS['agent.account.resolve'].payload,
      {
        agent: request.agent,
        workspaceId: request.workspaceId,
        ...(repoId ? { repoId } : {}),
        ...(accounts.length > 0 ? { accounts } : {})
      }
    )
    ref = decided.account
  } catch (error) {
    if (error instanceof PluginHookDeniedError) {
      throw error
    }
    // A broken hook must not stop a launch; the host's selection still applies.
    console.warn('[accounts] agent.account.resolve failed; following the host selection:', error)
    return null
  }
  if (!ref) {
    return null
  }
  const fresh = currentSettings()
  const hostAccounts = (fresh.claudeManagedAccounts ?? []).filter(isHostAccount)
  const resolved = resolveClaudeAccountRef(ref, hostAccounts, fresh.managedAccountDisplayNames)
  if (!resolved) {
    throw new LaunchAccountRefusedError(ref)
  }
  return { ...resolved, source: 'plugin' }
}
