import type { AgentSessionPromptSuggestion } from '../../../shared/agent-session/agent-session-wire'
import { isRootAgentJournalItem } from '../../../shared/agent-session/journal/agent-session-journal-producer'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { PromptSuggestionPredictorConfig } from '../../../shared/native-chat/prompt-suggestions/prompt-suggestion-predictor-config'
import type { AgentSessionJournal } from '../agent-session-journal/store/journal-store'
import type { JournalWriterCommit } from '../agent-session-journal/writing/journal-writer-changes'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/host/structured-agent-session-logger'
import type { SidecarPromptSuggestionRunInput } from './prompt-suggestion-sidecar-runner'

export type CommittedTurn = NonNullable<ReturnType<typeof readAgentJournalTurn>>

export type StructuredSidecarPromptSuggestionsHostHook = {
  observeCommit: (
    sessionId: string,
    journal: AgentSessionJournal,
    commit: JournalWriterCommit | undefined
  ) => void
  interestChanged: (sessionId: string, wanted: boolean) => void
  forget: (sessionId: string) => void
  dispose: () => void
}

export type StructuredPromptSuggestionControllerSettings =
  SidecarPromptSuggestionRunInput['settings'] & {
    nativeChatPromptSuggestions?: boolean
    nativeChatPromptSuggestionPredictor?: PromptSuggestionPredictorConfig
  }

export type StructuredPromptSuggestionControllerDeps = {
  isEnabled: () => boolean
  getSettings: () => StructuredPromptSuggestionControllerSettings
  onSettingsChanged?: (listener: () => void) => (() => void) | void
  getRecord: (sessionId: string) => AgentSessionRecord | null | undefined
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
  stateDirectory?: string
  hasChildWorkOpen: (sessionId: string) => boolean
  /** Whether the session's running provider emits its own suggestions; false means it started with them off. */
  nativePromptSuggestions?: (sessionId: string) => boolean | undefined
  publishPromptSuggestion: (
    sessionId: string,
    suggestion: AgentSessionPromptSuggestion | null
  ) => void
  generateNativeText?: SidecarPromptSuggestionRunInput['generateNativeText']
  getAgentEnvResolvers?: () => SidecarPromptSuggestionRunInput['agentEnvResolvers']
  logger?: StructuredAgentSessionLogger
  maxConcurrent?: number
}

export type CommittedRootTurnEdge =
  | { kind: 'none' }
  | { kind: 'running' }
  | {
      kind: 'completed'
      turnId: string
      turn: NonNullable<ReturnType<typeof readAgentJournalTurn>>
      recovered: boolean
    }

export function readCommittedRootTurnEdge(
  commit: JournalWriterCommit | undefined
): CommittedRootTurnEdge {
  if (!commit?.publication?.items?.length) {
    return { kind: 'none' }
  }
  let sawRunning = false
  let completedTurnId: string | null = null
  let completedTurn: ReturnType<typeof readAgentJournalTurn> = null
  let recovered = false
  for (const item of commit.publication.items) {
    if (!isRootAgentJournalItem(item)) {
      continue
    }
    const turn = readAgentJournalTurn(item.body)
    if (!turn) {
      continue
    }
    if (turn.state === 'running') {
      sawRunning = true
      completedTurnId = null
      completedTurn = null
    } else {
      sawRunning = false
      completedTurnId = turn.state === 'completed' ? turn.turnId : null
      completedTurn = turn
      recovered = item.recovered === true
    }
  }
  if (sawRunning) {
    return { kind: 'running' }
  }
  if (completedTurnId && completedTurn) {
    return { kind: 'completed', turnId: completedTurnId, turn: completedTurn, recovered }
  }
  return { kind: 'none' }
}

export class SidecarConcurrencyLimiter {
  private activeCount = 0
  private readonly waitQueue: (() => void)[] = []
  private disposed = false

  constructor(private readonly maxConcurrent: number) {}

  acquire(signal: AbortSignal): Promise<void> {
    if (this.activeCount < this.maxConcurrent) {
      this.activeCount += 1
      return Promise.resolve()
    }
    return new Promise((resolve, reject) => {
      if (signal.aborted || this.disposed) {
        reject(signal.reason ?? new Error('aborted'))
        return
      }
      const onSlot = (): void => {
        signal.removeEventListener('abort', onAbort)
        if (signal.aborted || this.disposed) {
          reject(signal.reason ?? new Error('aborted'))
          return
        }
        this.activeCount += 1
        resolve()
      }
      const onAbort = (): void => {
        const index = this.waitQueue.indexOf(onSlot)
        if (index !== -1) {
          this.waitQueue.splice(index, 1)
        }
        reject(signal.reason ?? new Error('aborted'))
      }
      signal.addEventListener('abort', onAbort, { once: true })
      this.waitQueue.push(onSlot)
    })
  }

  release(): void {
    this.activeCount = Math.max(0, this.activeCount - 1)
    while (this.activeCount < this.maxConcurrent && this.waitQueue.length > 0) {
      this.waitQueue.shift()?.()
    }
  }

  dispose(): void {
    this.disposed = true
    while (this.waitQueue.length > 0) {
      this.waitQueue.shift()?.()
    }
  }
}

export function notifyPromptSuggestionInterest(
  deps: {
    adapter: { promptSuggestionInterestChanged?: (sessionId: string, wanted: boolean) => void }
    sidecarPromptSuggestions?: Pick<StructuredSidecarPromptSuggestionsHostHook, 'interestChanged'>
  },
  sessionId: string,
  wanted: boolean
): void {
  deps.adapter.promptSuggestionInterestChanged?.(sessionId, wanted)
  deps.sidecarPromptSuggestions?.interestChanged(sessionId, wanted)
}

const MAX_REMEMBERED_SAMPLED_TURNS = 64

export function rememberSampledTurn(sampledTurnIds: Set<string>, turnId: string): void {
  sampledTurnIds.add(turnId)
  if (sampledTurnIds.size <= MAX_REMEMBERED_SAMPLED_TURNS) {
    return
  }
  const oldest = sampledTurnIds.values().next().value
  if (oldest !== undefined) {
    sampledTurnIds.delete(oldest)
  }
}
