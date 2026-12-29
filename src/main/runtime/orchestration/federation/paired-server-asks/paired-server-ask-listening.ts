// When this computer starts listening for asks from agents on the servers it is paired to: once the
// host serves, and when an agent here becomes able to take one. Nothing opens while no server is paired
// or no agent here is active.
import type { Bot } from '#shared/bot-types'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { AgentMailPart } from '../../mailbox/agent-mail-part'
import type { RuntimeOrchestrationPart } from '../../runtime-orchestration-part'

type BotsRead = {
  parts: {
    bots: {
      records: { enabled(): boolean; list(): readonly Pick<Bot, 'id' | 'name' | 'paused'>[] }
    }
  }
}

/** Whether this computer listens for asks from capable paired servers: some agent here can take one.
 *  With a server's switch off its asks prompt a person. */
export function listensForPairedServerAsks(runtime: BotsRead): boolean {
  return (
    runtime.parts.bots.records.enabled() &&
    runtime.parts.bots.records.list().some((bot) => !bot.paused)
  )
}

type ListeningRuntime = BotsRead & {
  onBotsWritten(listener: () => void): () => void
  parts: {
    mail: Pick<AgentMailPart, 'ensureOrchestrationPeerMailRelay'>
    orchestration: Pick<RuntimeOrchestrationPart, 'listOrchestrationWorkerServers'>
  }
}

/** Listens to the paired servers when an agent here can take an ask and a server is paired. */
export function listenForPairedServerAsksIfWanted(
  runtime: Omit<ListeningRuntime, 'onBotsWritten'>
): void {
  if (!listensForPairedServerAsks(runtime)) {
    return
  }
  void runtime.parts.orchestration
    .listOrchestrationWorkerServers()
    .then((servers) => {
      if (servers.length > 0) {
        runtime.parts.mail.ensureOrchestrationPeerMailRelay(undefined, { listen: true })
      }
    })
    .catch(() => undefined)
}

/** An agent saved or agents turned on here: it may now take asks the servers' agents send. */
export function watchPairedServerAskListening(
  runtime: ListeningRuntime,
  onSettingsChanged:
    | ((listener: (updates: Partial<GlobalSettings>) => void) => () => void)
    | undefined
): void {
  runtime.onBotsWritten(() => listenForPairedServerAsksIfWanted(runtime))
  onSettingsChanged?.((updates) => {
    if ('botsEnabled' in updates) {
      listenForPairedServerAsksIfWanted(runtime)
    }
  })
}
