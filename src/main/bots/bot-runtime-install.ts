import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RuntimeAccountController } from '../runtime/agent-session/environment/runtime-account-controller'
import type { usageLimitAccountSources } from '../runtime/agent-session/installation/usage-limit-account-usage'
import { runtimeBotChatTreeIndex } from './bot-chat-tree-host'
import { watchBotQuota } from './bot-quota-pause'
import { botSessionHooks } from './bot-turn-ended'

export function installRuntimeBots(
  runtime: OrcaRuntimeService,
  accounts: RuntimeAccountController,
  sources: () => ReturnType<typeof usageLimitAccountSources>
): void {
  runtime.botSessions = botSessionHooks(runtime)
  runtime.botChatTreeIndex = runtimeBotChatTreeIndex(runtime)
  accounts.watchUsage = (rates) => watchBotQuota(runtime, rates, sources())
}
