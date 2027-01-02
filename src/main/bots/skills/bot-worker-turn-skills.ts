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
import {
  type BotTurnProjectContextProvider,
  type BotTurnProjectContextState,
  botProjectContextAfterCompaction,
  botProjectContextUpdate,
  relinkedBotProjectContext,
  workerBotProjectContext
} from '../turns/bot-turn-project-context'

type WorkerTurnSkills = BotTurnSkills & {
  /** Moves on a launch or compaction, so a send planned before it doesn't count as given. */
  generation: number
  /** The latest send that gave `skills`. */
  givenBy?: string
  /** Linked Folder Projects context the launch gave and the links it reflects. */
  projectContext?: BotTurnProjectContextState
  /** The latest send that gave `projectContext`. */
  projectContextGivenBy?: string
}

/** `chat` with workers' turns answered by their linked skills and linked-project updates alone. */
export function withBotWorkerSkills(
  chat: Omit<BotTurnContext, 'workerLaunched'>,
  linkedSkills: BotTurnLinkedSkills,
  projectContext?: BotTurnProjectContextProvider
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
    const withSkills = workers.get(sessionId) ?? planned
    const nextProject = await relinkedBotProjectContext(
      projectContext,
      withSkills.botId,
      withSkills.projectContext
    )
    if (nextProject) {
      update(sessionId, { projectContext: nextProject })
    }
    const entry = workers.get(sessionId) ?? withSkills
    const nextSkills = linkedSkillsUpdate(entry)
    const nextProjectUpdate = botProjectContextUpdate(entry.projectContext)
    const text = [nextSkills?.text, nextProjectUpdate?.text].filter(Boolean).join('\n\n')
    if (!text) {
      return null
    }
    return {
      text,
      given: () => {
        const current = workers.get(sessionId)
        if (!current || current.generation !== entry.generation) {
          return
        }
        const fields: Partial<WorkerTurnSkills> = {}
        if (nextSkills) {
          fields.skills = nextSkills.skills
          fields.givenBy = id
        }
        if (
          nextProjectUpdate &&
          entry.projectContext &&
          current.projectContext &&
          current.projectContext.key === entry.projectContext.key &&
          current.projectContext.section === entry.projectContext.section
        ) {
          fields.projectContext = {
            ...current.projectContext,
            held: nextProjectUpdate.held
          }
          fields.projectContextGivenBy = id
        }
        if (Object.keys(fields).length > 0) {
          update(sessionId, fields)
        }
      }
    }
  }
  return {
    ...chat,
    launched: (sessionId, ...launch) => {
      workers.delete(sessionId)
      chat.launched(sessionId, ...launch)
    },
    workerLaunched: (sessionId, botId, section, delivered, project) => {
      const previous = workers.get(sessionId)
      workers.set(sessionId, {
        botId,
        ...launchedLinkedSkills(section, delivered),
        skillProjects: linkedProjectsKey(
          linkedSkills.launchScanned(sessionId),
          linkedSkills.launchDisabledSkills?.(sessionId),
          undefined
        ),
        generation: (previous?.generation ?? 0) + 1,
        ...(project
          ? { projectContext: workerBotProjectContext(project, previous?.projectContext) }
          : {})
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
          givenBy: undefined,
          projectContextGivenBy: undefined,
          ...(worker.projectContext
            ? { projectContext: botProjectContextAfterCompaction(worker.projectContext) }
            : {})
        })
      }
      chat.compacted?.(sessionId, ...context)
    },
    unrun: (sessionId, id) => {
      const worker = workers.get(sessionId)
      if (worker?.givenBy === id) {
        update(sessionId, { skills: null, givenBy: undefined })
      }
      if (worker?.projectContextGivenBy === id) {
        update(sessionId, {
          ...(worker.projectContext
            ? { projectContext: { ...worker.projectContext, held: null } }
            : {}),
          projectContextGivenBy: undefined
        })
      }
      return chat.unrun?.(sessionId, id)
    }
  }
}
