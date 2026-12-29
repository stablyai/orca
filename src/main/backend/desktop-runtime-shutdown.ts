import { disposeLoadedWslHookRelays } from '../agent-hooks/wsl-relay/lazy-wsl-hook-relay'
import type { BotMemoryRecord } from '../bots/soul-memory/bot-memory-record'
import { killAllPty } from '../providers/pty/kill-all'
import { stopQuitService } from '../startup/quit/quit-service-stop'

// Run after chat teardown and before the profile freezes. A failed cleanup must not forfeit the final save.
export async function finishDesktopRuntime(runtime: {
  bots: { memory: Pick<BotMemoryRecord, 'historySettled'> }
  disposeSkillUploadSessions(): Promise<void>
}): Promise<void> {
  stopQuitService('WSL hook relays', disposeLoadedWslHookRelays)
  stopQuitService('in-process terminals', killAllPty)
  await Promise.all([
    settle('connector turn events', async () => {
      const { settleOrcadConnectorTurns } = await import('../orcad/orcad-connector')
      await settleOrcadConnectorTurns()
    }),
    settle('bot memory', () => runtime.bots.memory.historySettled()),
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
