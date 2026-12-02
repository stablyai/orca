// Which of an agent's worker workspaces are someone else's work, so a person's agent status leaves
// them out (lists still show everyone's). A workspace is its Run's: the stamp (`runStarter`) on the
// latest Dispatch of the Task its lineage names. One with no Run or no stamp (made before stamping,
// or by an automation) is the owner's.
import { botHomeKey, type BotHomeOf } from '../../../shared/bots/bot-home-of'
import type { WorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { runStarter } from './chat-tab-person'

type Sources = Pick<OrcaRuntimeService, 'bots' | 'readAgentWorkspaceSet' | 'getOrchestrationDb'>

/** Agent id to its worker workspaces (by workspace key) that are not `person`'s work. */
export async function readWorkersOfOthers(
  sources: Sources,
  botIds: readonly string[],
  person: BotHomeOf
): Promise<Record<string, WorkspaceKey[]>> {
  const db = sources.getOrchestrationDb()
  const mine = botHomeKey(person)
  const byBot: Record<string, WorkspaceKey[]> = {}
  const named = new Set(botIds)
  // Never shared with an account, every Run of an agent is its owner's: nothing to read.
  const shared = sources.bots
    .list()
    .filter((bot) => named.has(bot.id) && bot.shares?.some((share) => share.kind === 'account'))
  for (const { id: botId } of shared) {
    const set = await sources.readAgentWorkspaceSet(botId)
    if (!set) {
      continue
    }
    const others = [...set.keys].filter((key) => {
      if (key === set.homeKey) {
        return false
      }
      const taskId = set.workerTaskIds.get(key)
      const run = taskId ? db.getDispatchContext(taskId) : undefined
      return (run ? runStarter(run) : 'owner') !== mine
    })
    if (others.length > 0) {
      byBot[botId] = others
    }
  }
  return byBot
}
