import type { LocalMessageTriggers } from '../../local-connectors/message-triggers'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { runtimeConversationHost } from '../../external-conversations/external-conversation-runtime-host'
import { installWeComHost } from '../../wecom/wecom-host-install'
import { wecomOwnerEdit } from '../../wecom/wecom-link-record'

/** Installs WeCom from startup/orcad wiring so connector-cloud never imports wecom back. */
export function installStartupWeComHost(options: {
  runtime: OrcaRuntimeService
  store: Store
  userDataPath: string
  messageTriggers: LocalMessageTriggers
}): () => void {
  const { runtime, store, userDataPath, messageTriggers } = options
  const wecomInstall = installWeComHost({
    deps: {
      userDataPath,
      getBots: () => store.getBots(),
      seam: () => runtime.parts.bots.getExternalConversationSeam(),
      host: () => runtimeConversationHost(runtime),
      updateBot: (id, updater) => runtime.parts.bots.records.update(id, updater),
      messageTriggers,
      onStateChanged: () => runtime.parts.bots.notifyBotsChanged({ kinds: ['settings'] }),
      onOwnerPaired: async (botId, botWid, ownerUserId) => {
        await runtime.parts.bots.records
          .update(botId, (saved) =>
            wecomOwnerEdit(saved, botWid, { ownerWeComUserId: ownerUserId })
          )
          .catch(() => undefined)
      }
    },
    onInstance: (service) => {
      runtime.parts.bots.wecomHost = service
    }
  })
  runtime.parts.bots.wecomHostLifecycle = wecomInstall
  return () => {
    runtime.parts.bots.wecomHostLifecycle = null
    wecomInstall.stop()
  }
}
