import { disposeLoadedWslHookRelays } from '../agent-hooks/wsl-relay/lazy-wsl-hook-relay'
import type { BotMemoryRecord } from '../bots/soul-memory/bot-memory-record'
import { ConnectorTurnEvents } from '../connector-cloud/connector-turn-events'
import { killAllPty } from '../providers/pty/kill-all'
import { stopQuitService } from '../startup/quit/quit-service-stop'

export async function finishDesktopRuntime(runtime: {
  parts: { bots: { records: { memory: Pick<BotMemoryRecord, 'historySettled'> } } }
  disposeSkillUploadSessions(): Promise<void>
}): Promise<void> {
  stopQuitService('WSL hook relays', disposeLoadedWslHookRelays)
  stopQuitService('in-process terminals', killAllPty)
  await Promise.all([
    settle('connector turn events', ConnectorTurnEvents.settled),
    settle('bot memory', () => runtime.parts.bots.records.memory.historySettled()),
    settle('skill uploads', () => runtime.disposeSkillUploadSessions()),
    process.platform === 'win32'
      ? settle('WSL channels', async () => {
          const { killWslChannelsInCloseGrace } =
            await import('../wsl/execution/wsl-command-channel')
          killWslChannelsInCloseGrace()
        })
      : undefined
  ])
}

async function settle(name: string, cleanup: () => Promise<void>): Promise<void> {
  try {
    await cleanup()
  } catch (error) {
    console.warn(`[quit] Failed to finish ${name}:`, error)
  }
}
