import { CODEX_PENDING_LOGIN_URL_CHANGED_CHANNEL } from '#shared/agent-accounts/codex/codex-auth-errors'
import {
  BACKEND_ACCOUNTS_IPC_INVOKE_CHANNELS,
  CLAUDE_ACCOUNT_IPC_CHANNELS,
  CODEX_ACCOUNT_IPC_CHANNELS,
  CODEX_CONFIG_SYNC_IPC_CHANNELS,
  COPILOT_ACCOUNT_CHANNELS,
  CURSOR_ACCOUNT_CHANNELS,
  DEEPSEEK_CREDENTIALS_CHANNELS,
  GROK_ACCOUNT_CHANNELS,
  MINIMAX_CREDENTIALS_CHANNELS,
  OPENCODE_GO_CREDENTIALS_CHANNELS,
  ZCODE_PLAN_CREDENTIALS_CHANNELS
} from '#shared/backend/backend-accounts-ipc-channels'
import type {
  BackendCoreIpcHostSendChannel,
  BackendRuntimeCoreIpcHostParams
} from '#shared/backend/backend-runtime-contract'
import type { AgentHookIpcRegistrar } from '../ipc/agent-hooks/agent-hooks'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { registerLazyBackendIpcGroup } from './backend-core-ipc-host'
import type { BackendExposedCoreServices } from './core-runtime'

export type RegisterBackendAccountsIpcOptions = {
  registrar: Pick<AgentHookIpcRegistrar, 'handle' | 'removeHandler'>
  runtime: OrcaRuntimeService
  store: Store
  services: BackendExposedCoreServices
  hostSend: (
    senderId: number | null,
    channel: BackendCoreIpcHostSendChannel,
    args: unknown[]
  ) => Promise<void> | void
  notifyHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<void>
}

/** Registers Claude/Codex account, config-sync, API-key credential, and provider-status handlers in the desktop backend. */
export function registerBackendAccountsIpcHandlers(
  options: RegisterBackendAccountsIpcOptions
): () => void {
  const { registrar, runtime, store, services, hostSend, notifyHost } = options
  const accountServices = services.accountServices
  if (!accountServices) {
    return () => {}
  }
  const { claudeAccounts, codexAccounts, rateLimits } = accountServices
  let disposed = false

  claudeAccounts.setWslSignInLinkOpener((signInLink) => {
    if (!disposed) {
      void notifyHost({ op: 'openAccountSignInLink', provider: 'claude', signInLink })
    }
  })
  codexAccounts.setWslLoginUrlOpener((signInLink) => {
    if (!disposed) {
      void notifyHost({ op: 'openAccountSignInLink', provider: 'codex', signInLink })
    }
  })
  const unsubscribePendingLoginUrl = codexAccounts.onPendingLoginUrlChanged((url) => {
    if (!disposed) {
      void hostSend(null, CODEX_PENDING_LOGIN_URL_CHANGED_CHANNEL, [url])
    }
  })
  // Clear any stale Codex sign-in link in open windows when a replacement backend boots.
  void hostSend(null, CODEX_PENDING_LOGIN_URL_CHANGED_CHANNEL, [codexAccounts.getPendingLoginUrl()])

  registerLazyBackendIpcGroup(registrar, CLAUDE_ACCOUNT_IPC_CHANNELS, async (ipc) => {
    const { registerClaudeAccountIpcHandlers } = await import('../ipc/accounts/claude-accounts')
    registerClaudeAccountIpcHandlers(
      claudeAccounts,
      (change, held) => runtime.parts.usageLimits.moveRunningClaudePanes(change, held),
      ipc
    )
  })
  registerLazyBackendIpcGroup(registrar, CODEX_ACCOUNT_IPC_CHANNELS, async (ipc) => {
    const { registerCodexAccountHandlers } = await import('../ipc/accounts/codex-accounts')
    registerCodexAccountHandlers(codexAccounts, () => store.getSettings(), ipc)
  })
  registerLazyBackendIpcGroup(registrar, CODEX_CONFIG_SYNC_IPC_CHANNELS, async (ipc) => {
    const { registerCodexConfigSyncHandlers } = await import('../ipc/accounts/codex-config-sync')
    registerCodexConfigSyncHandlers(codexAccounts.runtimeHomeService, ipc)
  })
  registerLazyBackendIpcGroup(registrar, OPENCODE_GO_CREDENTIALS_CHANNELS, async (ipc) => {
    const { registerOpenCodeGoCredentialsHandlers } =
      await import('../ipc/accounts/opencode-go-credentials')
    registerOpenCodeGoCredentialsHandlers(rateLimits, ipc)
  })
  registerLazyBackendIpcGroup(registrar, MINIMAX_CREDENTIALS_CHANNELS, async (ipc) => {
    const { registerMiniMaxCredentialsHandlers } =
      await import('../ipc/accounts/minimax-credentials')
    registerMiniMaxCredentialsHandlers(rateLimits, ipc)
  })
  registerLazyBackendIpcGroup(registrar, ZCODE_PLAN_CREDENTIALS_CHANNELS, async (ipc) => {
    const { registerZcodePlanCredentialsHandlers } =
      await import('../ipc/accounts/zcode-plan-credentials')
    registerZcodePlanCredentialsHandlers(rateLimits, ipc)
  })
  registerLazyBackendIpcGroup(registrar, DEEPSEEK_CREDENTIALS_CHANNELS, async (ipc) => {
    const { registerDeepSeekCredentialsHandlers } =
      await import('../ipc/accounts/deepseek-credentials')
    registerDeepSeekCredentialsHandlers(rateLimits, ipc)
  })
  registerLazyBackendIpcGroup(registrar, GROK_ACCOUNT_CHANNELS, async (ipc) => {
    const { registerGrokAccountHandlers } = await import('../ipc/accounts/grok-accounts')
    registerGrokAccountHandlers(ipc)
  })
  registerLazyBackendIpcGroup(registrar, CURSOR_ACCOUNT_CHANNELS, async (ipc) => {
    const { registerCursorAccountHandlers } = await import('../ipc/accounts/cursor-accounts')
    registerCursorAccountHandlers(rateLimits, ipc)
  })
  registerLazyBackendIpcGroup(registrar, COPILOT_ACCOUNT_CHANNELS, async (ipc) => {
    const { registerCopilotAccountHandlers } = await import('../ipc/accounts/copilot-accounts')
    registerCopilotAccountHandlers(ipc)
  })

  return () => {
    if (disposed) {
      return
    }
    disposed = true
    unsubscribePendingLoginUrl()
    claudeAccounts.setWslSignInLinkOpener(null)
    codexAccounts.setWslLoginUrlOpener(null)
    for (const channel of BACKEND_ACCOUNTS_IPC_INVOKE_CHANNELS) {
      registrar.removeHandler?.(channel)
    }
  }
}
