// The agent, model, effort and account `orca bot chats` shows for each chat.
import { getManagedAccountDisplayName } from '#shared/agent-accounts/managed-account-display-names'
import { isLegacyAgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { RuntimeHostPart } from '../../../../construction/runtime-host-part'

/** A runtime whose settings label accounts; absent in runtimes built without a host part. */
export type ChatAccountRuntime = { parts: { host?: Pick<RuntimeHostPart, 'requireStore'> } }

type ChatAccountSettings = Partial<
  Pick<
    GlobalSettings,
    'claudeManagedAccounts' | 'codexManagedAccounts' | 'managedAccountDisplayNames'
  >
>

/** The account settings `orca bot chats` labels accounts from; absent when the store is not up. */
function readChatAccountSettings(runtime: ChatAccountRuntime): ChatAccountSettings | undefined {
  try {
    return runtime.parts.host?.requireStore().getSettings()
  } catch {
    return undefined
  }
}

/** Labels a chat's account for `orca bot chats` from the runtime's settings. */
export function chatAccountResolver(
  runtime: ChatAccountRuntime
): (record: AgentSessionConversationView) => string | undefined {
  const settings = readChatAccountSettings(runtime)
  return (record) => resolveChatAccountLabel(record, settings)
}

/** Resolves a displayable account label for `orca bot chats` from session record + settings. */
export function resolveChatAccountLabel(
  record: AgentSessionConversationView,
  settings: ChatAccountSettings | undefined
): string | undefined {
  const launchedId = record.launchedAccount?.accountId
  const accountHome = record.launchedAccount?.accountHome ?? record.accountHome
  const legacyPath =
    accountHome && isLegacyAgentSessionAccountHome(accountHome)
      ? normalizeRuntimePathForComparison(accountHome.path)
      : null
  if (record.provider === 'claude' && settings?.claudeManagedAccounts?.length) {
    const match = settings.claudeManagedAccounts.find(
      (account) =>
        (launchedId !== undefined && account.id === launchedId) ||
        (legacyPath !== null &&
          (normalizeRuntimePathForComparison(account.managedAuthPath) === legacyPath ||
            (account.wslLinuxAuthPath != null &&
              normalizeRuntimePathForComparison(account.wslLinuxAuthPath) === legacyPath)))
    )
    if (match) {
      return (
        getManagedAccountDisplayName(settings.managedAccountDisplayNames, 'claude', match.id) ??
        match.email
      )
    }
  }
  if (record.provider === 'codex' && settings?.codexManagedAccounts?.length) {
    const match = settings.codexManagedAccounts.find(
      (account) =>
        (launchedId !== undefined && account.id === launchedId) ||
        (legacyPath !== null &&
          normalizeRuntimePathForComparison(account.managedHomePath) === legacyPath)
    )
    if (match) {
      return (
        getManagedAccountDisplayName(settings.managedAccountDisplayNames, 'codex', match.id) ??
        match.email
      )
    }
  }
  if (
    accountHome &&
    !isLegacyAgentSessionAccountHome(accountHome) &&
    accountHome.locator.kind === 'managed'
  ) {
    return accountHome.locator.managedProfileId
  }
  return launchedId || undefined
}

/** Extracts displayable agent, model, effort, and account fields for a `bots.chats` row. */
export function resolveChatRuntimeFields(
  record: AgentSessionConversationView,
  resolveAccount?: (record: AgentSessionConversationView) => string | undefined
): { agent?: string; model?: string; effort?: string; account?: string } {
  const agent = typeof record.provider === 'string' && record.provider ? record.provider : undefined
  const model =
    typeof record.options?.model === 'string' && record.options.model
      ? record.options.model
      : undefined
  const effort =
    typeof record.options?.effort === 'string' && record.options.effort
      ? record.options.effort
      : undefined
  const account = resolveAccount?.(record)
  return {
    ...(agent ? { agent } : {}),
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(account ? { account } : {})
  }
}
