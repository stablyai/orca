import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RuntimeAccountController } from '../runtime/agent-session/environment/runtime-account-controller'
import { runtimeBotChatTreeIndex } from './bot-chat-tree-host'
import { watchBotQuota } from './bot-quota-pause'
import { botSessionHooks } from './bot-turn-ended'

export function installRuntimeBots(
  runtime: OrcaRuntimeService,
  accounts: RuntimeAccountController
): void {
  runtime.botSessions = botSessionHooks(runtime)
  runtime.botChatTreeIndex = runtimeBotChatTreeIndex(runtime)
  accounts.watchUsage = (rates) => watchBotQuota(runtime, rates)
}
