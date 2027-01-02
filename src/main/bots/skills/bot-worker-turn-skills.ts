// The linked-project skills a worker in a bot's home still needs: the only bot context its turns carry.
import type { StructuredAgentSessionTurnContextPlan } from '../../native-chat/agent-session-wire/structured-agent-session-turn-context'
import type { BotTurnContext } from '../turns/bot-turn-context-types'
import {
  type BotTurnLinkedSkills,
  type BotTurnSkills,
  launchedLinkedSkills,
  linkedProjectsKey,
  linkedSkillsUpdate,
  relinkedSkills,
  skillsAfterCompaction
} from './bot-turn-linked-skills'

type WorkerTurnSkills = BotTurnSkills & {
  /** Moves on a launch or compaction, so a send planned before it doesn't count as given. */
  generation: number
  /** The latest send that gave `skills`. */
  givenBy?: string
}

/** `chat` with workers' turns answered by their linked skills alone. */
export function withBotWorkerSkills(
  chat: Omit<BotTurnContext, 'workerLaunched'>,
  linkedSkills: BotTurnLinkedSkills
): BotTurnContext {
  const workers = new Map<string, WorkerTurnSkills>()
  const update = (sessionId: string, fields: Partial<WorkerTurnSkills>): void => {
    const entry = workers.get(sessionId)
    if (entry) {
      workers.set(sessionId, { ...entry, ...fields })
    }
  }
  const planWorker = async (
    sessionId: string,
    planned: WorkerTurnSkills,
    id: string | undefined
  ): Promise<StructuredAgentSessionTurnContextPlan | null> => {
    const relinked = await relinkedSkills(linkedSkills, sessionId, planned, true)
    if (relinked) {
      update(sessionId, relinked)
    }
    const entry = workers.get(sessionId) ?? planned
    const next = linkedSkillsUpdate(entry)
    return (
      next && {
        text: next.text,
        given: () => {
          if (workers.get(sessionId)?.generation === entry.generation) {
            update(sessionId, { skills: next.skills, givenBy: id })
          }
        }
      }
    )
  }
  return {
    ...chat,
    launched: (sessionId, ...launch) => {
      workers.delete(sessionId)
      chat.launched(sessionId, ...launch)
    },
    workerLaunched: (sessionId, botId, section, delivered) => {
      workers.set(sessionId, {
        botId,
        ...launchedLinkedSkills(section, delivered),
        skillProjects: linkedProjectsKey(
          linkedSkills.launchScanned(sessionId),
          linkedSkills.launchDisabledSkills?.(sessionId),
          undefined
        ),
        generation: (workers.get(sessionId)?.generation ?? 0) + 1
      })
    },
    linkedSkillsLaunched: (sessionId, section, delivered) => {
      update(sessionId, launchedLinkedSkills(section, delivered))
      chat.linkedSkillsLaunched(sessionId, section, delivered)
    },
    plan: (sessionId, message, held, id, context) => {
      const worker = workers.get(sessionId)
      return worker
        ? planWorker(sessionId, worker, id)
        : chat.plan(sessionId, message, held, id, context)
    },
    launchUpdate: async (sessionId, message, held, id, context) => {
      const worker = workers.get(sessionId)
      return worker
        ? planWorker(sessionId, worker, id)
        : (chat.launchUpdate?.(sessionId, message, held, id, context) ?? null)
    },
    compacted: (sessionId, ...context) => {
      const worker = workers.get(sessionId)
      if (worker) {
        update(sessionId, {
          skills: skillsAfterCompaction(worker),
          generation: worker.generation + 1,
          givenBy: undefined
        })
      }
      chat.compacted?.(sessionId, ...context)
    },
    unrun: (sessionId, id) => {
      if (workers.get(sessionId)?.givenBy === id) {
        update(sessionId, { skills: null, givenBy: undefined })
      }
      return chat.unrun?.(sessionId, id)
    }
  }
}
