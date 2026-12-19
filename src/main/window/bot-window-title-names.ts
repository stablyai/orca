import { parseExecutionHostId } from '../../shared/execution-host/execution-host'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

export type BotWindowTitleNamesRuntime = {
  readonly pairedBotRosters: Pick<
    OrcaRuntimeService['pairedBotRosters'],
    'read' | 'lastRead' | 'subscribe'
  >
  readonly windowOwnership: Pick<
    OrcaRuntimeService['windowOwnership'],
    'claimsSnapshot' | 'hasSecondaryClaims'
  >
}

/**
 * A paired server's bot is titled by the roster main last read, which may predate the bot (one just
 * created there). Read the servers of unnamed bot claims, and retitle when a read answers.
 */
export function installBotWindowTitleNameSync(
  runtime: BotWindowTitleNamesRuntime,
  invalidateBaseTitles: () => void
): { syncOnOwnershipChanged(): void; dispose(): void } {
  const unsubscribe = runtime.pairedBotRosters.subscribe(() => {
    if (runtime.windowOwnership.hasSecondaryClaims()) {
      invalidateBaseTitles()
    }
  })
  const syncOnOwnershipChanged = (): void => {
    const known = new Map<string, Set<string>>()
    for (const roster of runtime.pairedBotRosters.lastRead()) {
      known.set(roster.environmentId, new Set(roster.bots.map((bot) => bot.id)))
    }
    const unnamed = new Set<string>()
    for (const entry of runtime.windowOwnership.claimsSnapshot().claims) {
      for (const claim of entry.claims) {
        if (claim.kind !== 'bot') {
          continue
        }
        const host = parseExecutionHostId(claim.hostId)
        if (host?.kind === 'runtime' && !known.get(host.environmentId)?.has(claim.botId)) {
          unnamed.add(host.environmentId)
        }
      }
    }
    if (unnamed.size > 0) {
      void runtime.pairedBotRosters.read(unnamed).catch(() => {})
    }
  }
  syncOnOwnershipChanged()
  return { syncOnOwnershipChanged, dispose: unsubscribe }
}
