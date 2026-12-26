import {
  selectClaudeBackgroundTask,
  type ClaudeBackgroundTaskIndex,
  type ClaudeBackgroundTaskDescriptor
} from '../background-tasks/claude-background-task-identity'
import type { AgentJournalProducerLinkage } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { isBoundedClaudeTaskId } from '../background-tasks/claude-background-task-frames'
import type { JournalThreadGoalSource } from '../../native-chat/agent-session-journal/projection/journal-thread-goal-source'

type Reading = {
  canonicalByToolUse: Map<string, string>
  attemptByAgent: Map<string, number>
  parents: Map<string, Map<string | undefined, AgentJournalProducerLinkage>>
  latestParent: Map<string, string | undefined>
  backgrounds: Map<string, ClaudeBackgroundTaskIndex>
  subagents: Set<string>
  /** Subagents told to outlive their turn; the rest ran in the foreground. */
  backgroundSubagents: Set<string>
  /** Task/tool id -> launching turn item id (or root origin turn item id). */
  launchOriginByKey: Map<string, string>
}

export type ClaudeUnansweredSend = {
  clientMessageId: string
  requestedAt: number
}

/** The saved facts a Claude acquisition reads in one observation, before translating. */
export type ClaudeJournalSnapshot = {
  canonicalByToolUse: [toolUseId: string, agentId: string][]
  attemptByAgent: [agentId: string, attempt: number][]
  parents: [
    agentId: string,
    runs: [run: string | undefined, linkage: AgentJournalProducerLinkage][]
  ][]
  backgrounds: [
    taskId: string,
    index: {
      latest?: ClaudeBackgroundTaskDescriptor
      unresolved?: ClaudeBackgroundTaskDescriptor
      aliases: [string, ClaudeBackgroundTaskDescriptor][]
    }
  ][]
  subagents: string[]
  backgroundSubagents?: string[]
  launchOriginByKey?: [key: string, originTurnItemId: string][]
  unansweredSends?: ClaudeUnansweredSend[]
  unansweredSendsTruncated?: boolean
  threadGoal: JournalThreadGoalSource
}

/** One row's contribution, stored beside it so a snapshot never decodes bodies. */
export function claudeAgentRowFacts({
  agentId,
  providerParentRef,
  producerKind,
  attempt
}: AgentJournalProducerLinkage): {
  agentId: string
  parentRef: string | null
  attempt: number
} | null {
  if (producerKind !== 'agent' || agentId === undefined) {
    return null
  }
  // Provisional self-stamps do not establish aliases.
  const aliases =
    providerParentRef !== undefined &&
    agentId !== providerParentRef &&
    isBoundedClaudeTaskId(agentId) &&
    isBoundedClaudeTaskId(providerParentRef)
  return { agentId, parentRef: aliases ? providerParentRef : null, attempt: attempt ?? 1 }
}

/** Cache per bound journal epoch; reads before binding must not populate the cache. */
export class ClaudeJournaledSubagents {
  private snapshot: ClaudeJournalSnapshot | null = null
  private reading: Reading | null = null

  constructor(private readonly current: () => ClaudeJournalSnapshot | null) {}

  canonical = (toolUseId: string): string | null =>
    this.read()?.canonicalByToolUse.get(toolUseId) ?? null

  /** Zero means no journaled attempt. */
  attempt = (agentId: string): number => this.read()?.attemptByAgent.get(agentId) ?? 0

  parent = (taskId: string, run?: string): string | undefined =>
    run === undefined
      ? this.read()?.latestParent.get(taskId)
      : this.read()?.parents.get(taskId)?.get(run)?.parentAgentId

  background = (taskId: string, run?: string): ClaudeBackgroundTaskDescriptor | undefined =>
    selectClaudeBackgroundTask(this.read()?.backgrounds.get(taskId), run)

  isSubagent = (taskId: string): boolean => this.read()?.subagents.has(taskId) === true
  private launches: { reading: Reading; byAgent: Map<string, string> } | null = null

  /** The latest call that launched it (a resumed subagent has several), from a reverse index
   *  built once per snapshot. */
  launchOf = (taskId: string): string | undefined => {
    const reading = this.read()
    if (!reading) {
      return undefined
    }
    if (this.launches?.reading !== reading) {
      const byAgent = new Map<string, string>()
      for (const [toolUseId, agentId] of reading.canonicalByToolUse) {
        byAgent.set(agentId, toolUseId)
      }
      this.launches = { reading, byAgent }
    }
    return this.launches.byAgent.get(taskId)
  }
  isBackgroundSubagent = (taskId: string): boolean =>
    this.read()?.backgroundSubagents.has(taskId) === true

  launchOrigin = (taskId?: string, toolUseId?: string): string | undefined => {
    const map = this.read()?.launchOriginByKey
    return (toolUseId ? map?.get(toolUseId) : undefined) ?? (taskId ? map?.get(taskId) : undefined)
  }

  /** Dereference the acquisition's current snapshot; a replacement swaps it whole. */
  private read(): Reading | null {
    const snapshot = this.current()
    if (snapshot !== this.snapshot) {
      this.snapshot = snapshot
      this.reading = snapshot && {
        canonicalByToolUse: new Map(snapshot.canonicalByToolUse),
        attemptByAgent: new Map(snapshot.attemptByAgent),
        parents: new Map(snapshot.parents.map(([id, runs]) => [id, new Map(runs)])),
        latestParent: new Map(
          snapshot.parents.map(([id, runs]) => [id, runs.at(-1)?.[1].parentAgentId])
        ),
        backgrounds: new Map(
          snapshot.backgrounds.map(([id, index]) => [
            id,
            {
              ...index,
              aliases: new Map(index.aliases)
            }
          ])
        ),
        subagents: new Set(snapshot.subagents),
        backgroundSubagents: new Set(snapshot.backgroundSubagents ?? []),
        launchOriginByKey: new Map(snapshot.launchOriginByKey ?? [])
      }
    }
    return this.reading
  }
}
