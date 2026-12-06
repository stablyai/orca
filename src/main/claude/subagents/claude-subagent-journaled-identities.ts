import {
  indexClaudeBackgroundTask,
  selectClaudeBackgroundTask,
  type ClaudeBackgroundTaskIndex,
  type ClaudeBackgroundTaskDescriptor
} from '../background-tasks/claude-background-task-identity'
import { parseAgentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { isBackgroundTaskBlock } from '../../../shared/native-chat/native-chat-types'
import type { AgentJournalProducerLinkage } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { namedSubagents } from '../../../shared/native-chat/transcript/subagents/native-chat-subagent-items'
import type { JournalItemLinkageVisitor } from '../../native-chat/agent-session-journal/journal-store-contracts'
import { isBoundedClaudeTaskId } from '../background-tasks/claude-background-task-frames'
import type { JournalThreadGoalSource } from '../../native-chat/agent-session-journal/projection/journal-thread-goal-source'
import {
  claimKeptClaudeSourceBlock,
  indexKeptClaudeSourceBlocks,
  type KeptClaudeSourceBlock
} from '../relay/claude-kept-turn'
import {
  createClaudeSavedSourceBlockCollector,
  hasClaudeMessageIdBloom
} from '../structured/journal/claude-opened-message-ids'

type Reading = {
  canonicalByToolUse: Map<string, string>
  attemptByAgent: Map<string, number>
  parents: Map<string, Map<string | undefined, AgentJournalProducerLinkage>>
  latestParent: Map<string, string | undefined>
  backgrounds: Map<string, ClaudeBackgroundTaskIndex>
  subagents: Set<string>
  /** Subagents told to outlive their turn; the rest ran in the foreground. */
  backgroundSubagents: Set<string>
  /** Saved `block:<id>:<index>` pairs (root and subagent) keyed by `${sessionId}\u0000${messageId}`. */
  savedSourceBlocks: Set<string>
  /** Fixed 512 KiB Bloom filter holding overflow when a session exceeds `MAX_EXACT_SAVED_SOURCE_BLOCKS`. */
  savedSourceBlocksBloom: Uint8Array | null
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
  /** Saved `block:<id>:<index>` message ids (root and subagent) so reused ids stay off prior rows. */
  savedSourceBlocks?: [sessionId: string, messageId: string][]
  /** Overflow Bloom filter when saved source blocks exceed `MAX_EXACT_SAVED_SOURCE_BLOCKS`. */
  savedSourceBlocksBloom?: Uint8Array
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

/** The memory journal's fold; the SQL journal reads the same facts from claudeAgentRowFacts columns. */
type ClaudeLinkageJournal = {
  visitItemsWithLinkage(visit: JournalItemLinkageVisitor): void
  threadGoalSource(): JournalThreadGoalSource
}

/** Visit visible items in insertion order, as the memory journal does. */
export function readClaudeJournalSnapshot(journal: ClaudeLinkageJournal): ClaudeJournalSnapshot {
  const { reading, savedSourceBlocks, savedSourceBlocksBloom } = read(journal)
  return {
    canonicalByToolUse: [...reading.canonicalByToolUse],
    attemptByAgent: [...reading.attemptByAgent],
    parents: [...reading.parents].map(([id, runs]) => [id, [...runs]]),
    backgrounds: [...reading.backgrounds].map(([id, index]) => [
      id,
      {
        ...index,
        aliases: [...index.aliases]
      }
    ]),
    subagents: [...reading.subagents],
    backgroundSubagents: [...reading.backgroundSubagents],
    savedSourceBlocks,
    ...(savedSourceBlocksBloom ? { savedSourceBlocksBloom } : {}),
    threadGoal: journal.threadGoalSource()
  }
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
  private adoptedKeptTurnId: string | null = null
  private keptSourceBlocks = new Map<string, KeptClaudeSourceBlock[]>()

  adoptKeptTurn = (
    turnId: string | null,
    sourceBlocks: readonly KeptClaudeSourceBlock[] = []
  ): void => {
    this.adoptedKeptTurnId = turnId
    this.keptSourceBlocks = indexKeptClaudeSourceBlocks(sourceBlocks)
  }

  /** True when a final frame is completing its own unfollowed running `block:<id>:<index>` on kept reattach. */
  canResumeSavedBlock = (
    currentTurn: { id: string | null },
    kind: 'text' | 'thinking',
    sessionId: string,
    messageId: string,
    index: number,
    parentToolUseId: string | null,
    finalText: string
  ): boolean =>
    claimKeptClaudeSourceBlock(this.keptSourceBlocks, {
      adoptedTurnId: this.adoptedKeptTurnId,
      currentTurnId: currentTurn.id,
      kind,
      sessionId,
      messageId,
      index,
      parentToolUseId,
      incomingAgentId: parentToolUseId ? this.canonical(parentToolUseId) : null,
      finalText
    })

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

  blockIdentityDeps = (currentTurn: { id: string | null }, kind: 'text' | 'thinking') => ({
    priorMessageId: this.hasPriorSourceBlock,
    canResumeSavedBlock: (s: string, id: string, i: number, p: string | null, text: string) =>
      this.canResumeSavedBlock(currentTurn, kind, s, id, i, p, text)
  })

  /** True when any saved `block:<messageId>:<index>` row (root or subagent) already exists. */
  hasPriorSourceBlock = (sessionId: string, messageId: string): boolean => {
    const reading = this.read()
    if (!reading) {
      return false
    }
    const key = `${sessionId}\u0000${messageId}`
    return (
      reading.savedSourceBlocks.has(key) ||
      (reading.savedSourceBlocksBloom !== null &&
        hasClaudeMessageIdBloom(reading.savedSourceBlocksBloom, key))
    )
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
        savedSourceBlocks: new Set(
          (snapshot.savedSourceBlocks ?? []).map(
            ([sessionId, messageId]) => `${sessionId}\u0000${messageId}`
          )
        ),
        savedSourceBlocksBloom: snapshot.savedSourceBlocksBloom ?? null
      }
    }
    return this.reading
  }
}

function read(journal: Pick<ClaudeLinkageJournal, 'visitItemsWithLinkage'>) {
  const reading: Reading = {
    canonicalByToolUse: new Map(),
    attemptByAgent: new Map(),
    parents: new Map(),
    latestParent: new Map(),
    backgrounds: new Map(),
    subagents: new Set(),
    backgroundSubagents: new Set(),
    savedSourceBlocks: new Set(),
    savedSourceBlocksBloom: null
  }
  const sourceBlocks = createClaudeSavedSourceBlockCollector()
  journal.visitItemsWithLinkage((itemId, _sequence, body, linkage) => {
    if (linkage.agentId !== undefined && linkage.producerKind === 'agent') {
      const parents = reading.parents.get(linkage.agentId) ?? new Map()
      parents.delete(linkage.providerParentRef)
      parents.set(linkage.providerParentRef, linkage)
      reading.parents.set(linkage.agentId, parents)
      reading.latestParent.set(linkage.agentId, linkage.parentAgentId)
    }
    if (body.kind === 'message') {
      const identity = parseAgentJournalItemKey(itemId)
      if (identity?.provider === 'claude' && identity.uuid.startsWith('block:')) {
        const lastColon = identity.uuid.lastIndexOf(':')
        const messageId =
          lastColon > 'block:'.length ? identity.uuid.slice('block:'.length, lastColon) : ''
        if (messageId) {
          sourceBlocks.add(identity.sessionId, messageId)
        }
      }
      for (const block of body.blocks.filter(isBackgroundTaskBlock)) {
        const index = reading.backgrounds.get(block.taskId) ?? { aliases: new Map() }
        indexClaudeBackgroundTask(index, itemId, block.taskId, block.parentToolUseId, linkage)
        reading.backgrounds.set(block.taskId, index)
      }
    }
    readAgentRow(reading, linkage)
    if (body.kind === 'message' && linkage.agentId === undefined) {
      for (const entry of body.blocks.flatMap(namedSubagents)) {
        reading.subagents.add(entry.id)
      }
      for (const block of body.blocks) {
        if (block.type === 'subagent' && block.background === true) {
          reading.backgroundSubagents.add(block.id)
        }
        // The saved roster row names its launching call, so a reattach maps a subagent that saved
        // no row of its own yet; the subagent's own rows, where saved, name it too.
        if (
          block.type === 'subagent' &&
          block.run &&
          block.run !== block.id &&
          !reading.canonicalByToolUse.has(block.run)
        ) {
          reading.canonicalByToolUse.set(block.run, block.id)
        }
      }
    }
  })
  return { reading, ...sourceBlocks.finish() }
}

function readAgentRow(reading: Reading, linkage: AgentJournalProducerLinkage): void {
  const facts = claudeAgentRowFacts(linkage)
  if (!facts) {
    return
  }
  reading.attemptByAgent.set(
    facts.agentId,
    Math.max(facts.attempt, reading.attemptByAgent.get(facts.agentId) ?? 1)
  )
  if (facts.parentRef !== null) {
    reading.canonicalByToolUse.set(facts.parentRef, facts.agentId)
  }
}
