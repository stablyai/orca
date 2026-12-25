import type { Bot } from '#shared/bot-types'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { BotModelRelayController } from './bot-model-relay-controller'
import { modelRelayFailureSummary, modelRelayTranslate } from './bot-model-relay-copy'
import { modelServicesReachable } from './bot-model-relay-network'
import { BotModelRelayStore, modelRelayFileIo, modelRelayStoreFile } from './bot-model-relay-store'
import { runtimeBotOwnerNotice } from './automations/bot-could-not-finish'
import { syncBotRelaySetup } from './bot-effective-setup'

export type BotModelRelayRuntimeSource = {
  bots: { list(): Bot[] }
  notifyBotsChanged?: (scope: { botIds?: string[]; kinds: ['settings'] }) => void
}

export function createBotModelRelay(runtime: BotModelRelayRuntimeSource): BotModelRelayController {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime owner passes its full service instance.
  const service = runtime as unknown as OrcaRuntimeService
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reads the runtime's protected members from the owning factory.
  const internals = runtime as unknown as {
    notifyBotsChanged?: (scope: { botIds?: string[]; kinds: ['settings'] }) => void
  }
  const store = new BotModelRelayStore(
    modelRelayFileIo(() => modelRelayStoreFile(getProfileUserDataPath()))
  )
  const relay = new BotModelRelayController({
    bots: () => runtime.bots.list(),
    store,
    networkReachable: () => modelServicesReachable(),
    notifyOwner: (bot, failures) => {
      const owner = runtimeBotOwnerNotice(service)
      owner.notify({
        id: `bot-model-relay-stopped:${bot.id}`,
        title: modelRelayTranslate('ownerStoppedTitle', '{{bot}}: model relay stopped', {
          bot: bot.name
        }),
        body: modelRelayTranslate(
          'ownerStoppedBody',
          'All available models failed ({{failures}}). Check quotas or sign-ins, or pick a model to retry.',
          { failures: modelRelayFailureSummary(failures) }
        ),
        worktreeId: folderWorkspaceKey(bot.folderWorkspaceId),
        ...(bot.chatSessionId ? { paneKey: chatPaneKey(bot.chatSessionId) } : {})
      })
    },
    onStateChanged: (botId) =>
      internals.notifyBotsChanged?.({
        ...(botId ? { botIds: [botId] } : {}),
        kinds: ['settings']
      }),
    onActiveSlotChanged: (botId, _from, _to, _bot, options) =>
      syncBotRelaySetup(service, botId, options)
  })
  relay.start()
  return relay
}
