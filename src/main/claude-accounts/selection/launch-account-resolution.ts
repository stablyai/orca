import {
  resolveClaudeAccountRef,
  type LaunchAccountSource,
  type ResolvedLaunchAccount
} from '../../../shared/agent-accounts/launch-account-ref'
import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import type { RateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { launchAccountCandidates } from './launch-account-candidates'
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
  botId?: string
  automationId?: string
  /** An account the caller of this launch named. It wins and is never hooked. */
  explicit?: string
  /** The account saved on the bot and on the automation, when set. */
  bot?: string
  automation?: string
  /** `host` on the record whose account is used: an account that cannot be resolved follows the
   *  host's selection (with a warning) instead of refusing the launch. */
  fallback?: 'host'
}

export type LaunchAccountSettings = {
  claudeManagedAccounts?: readonly ClaudeManagedAccount[]
  managedAccountDisplayNames?: ManagedAccountDisplayNames
} & Partial<
  Pick<GlobalSettings, 'activeClaudeManagedAccountId' | 'activeClaudeManagedAccountIdsByRuntime'>
>

/** An account was asked for, by the launch, its bot or automation or a plugin, and cannot be used. */
export class LaunchAccountRefusedError extends Error {
  constructor(
    readonly source: LaunchAccountSource,
    readonly ref: string
  ) {
    super(
      `The ${source} account "${ref}" matches no saved account, or more than one. The launch was refused rather than run on another account. Fix the account, set it to "system", or set accountFallback to "host" to follow the host selection.`
    )
    this.name = 'LaunchAccountRefusedError'
  }
}

/**
 * The account one launch should run under, or null to follow the host's selection.
 * Order: the launch's own account, then `agent.account.resolve` over the automation's account,
 * else the bot's. Nothing requested follows the host's selection. A requested account that matches
 * no saved account, or two, throws `LaunchAccountRefusedError`, unless the record opted into
 * `fallback: 'host'`. A plugin that must refuse says so with `{ deny }`, which throws too.
 * `readUsage` is the usage Orca already holds, read only when a plugin wants the hook.
 */
export async function resolveLaunchAccount(
  request: LaunchAccountRequest,
  settings: LaunchAccountSettings,
  readUsage?: () => Promise<Pick<RateLimitState, 'claude' | 'inactiveClaudeAccounts'> | null>
): Promise<ResolvedLaunchAccount | null> {
  const own = request.explicit ?? request.automation ?? request.bot
  let ref = own
  let source: LaunchAccountSource | undefined =
    request.explicit !== undefined
      ? 'launch'
      : request.automation
        ? 'automation'
        : request.bot
          ? 'bot'
          : undefined
  if (request.explicit === undefined && pluginHookWanted('agent.account.resolve')) {
    try {
      const accounts = settings.claudeManagedAccounts ?? []
      const usage = accounts.length > 0 ? await readUsage?.().catch(() => null) : null
      const candidates = launchAccountCandidates(accounts, settings, usage ?? null)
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
          ...(candidates.length > 0 ? { accounts: candidates } : {}),
          ...(request.botId ? { botId: request.botId } : {}),
          ...(request.automationId ? { automationId: request.automationId } : {}),
          ...(own ? { account: own } : {})
        }
      )
      if (decided.account !== own) {
        source = decided.account ? 'plugin' : undefined
      }
      ref = decided.account
    } catch (error) {
      if (error instanceof PluginHookDeniedError) {
        throw error
      }
      // A broken hook must not stop a launch; the account the record names still applies.
      console.warn('[accounts] agent.account.resolve failed; using the saved account:', error)
    }
  }
  if (!ref) {
    return null
  }
  const resolved = resolveClaudeAccountRef(
    ref,
    settings.claudeManagedAccounts ?? [],
    settings.managedAccountDisplayNames
  )
  if (!resolved) {
    if (request.fallback === 'host') {
      console.warn(
        `[accounts] launch account "${ref}" cannot be resolved; accountFallback is host, following the host selection`
      )
      return null
    }
    throw new LaunchAccountRefusedError(source ?? 'launch', ref)
  }
  return { ...resolved, ...(source ? { source } : {}) }
}
