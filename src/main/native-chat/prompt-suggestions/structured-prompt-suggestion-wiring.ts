import type { StructuredAgentSessionAdapter } from '../agent-session-wire/providers/structured-agent-session-adapter'
import {
  agentJournalItemPosition,
  compareAgentJournalPositions
} from '#shared/agent-session/journal/agent-session-journal-position'
import type { AgentJournalPosition } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionPromptSuggestion } from '#shared/agent-session/agent-session-wire'
import { isRootAgentJournalItem } from '#shared/agent-session/journal/agent-session-journal-producer'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import type {
  PredictionPolicy,
  PromptSuggestionPredictorConfig
} from '#shared/native-chat/prompt-suggestions/prompt-suggestion-predictor-config'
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
  nativeEnabled?: () => boolean
  invalidate?: (sessionId: string) => void
  forget: (sessionId: string) => void
  dispose: () => void
}

export type StructuredPromptSuggestionControllerSettings =
  SidecarPromptSuggestionRunInput['settings'] & {
    nativeChatPromptSuggestions?: boolean
    nativeChatPredictionPolicy?: PredictionPolicy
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
  clearPromptSuggestions: () => void
  publishPromptSuggestion: (
    sessionId: string,
    suggestion: AgentSessionPromptSuggestion | null
  ) => void
  nativeInterest?: (sessionId: string, wanted: boolean) => void
  predictionCapability?: StructuredAgentSessionAdapter['predictionCapability']
  generateNativeText?: SidecarPromptSuggestionRunInput['generateNativeText']
  getAgentEnvResolvers?: () => SidecarPromptSuggestionRunInput['agentEnvResolvers']
  logger?: StructuredAgentSessionLogger
  maxConcurrent?: number
}

type CommittedRootTurnEdge = {
  position: AgentJournalPosition
  turn: CommittedTurn
  recovered: boolean
}

export function readCommittedRootTurnEdge(
  commit: JournalWriterCommit | undefined
): CommittedRootTurnEdge | undefined {
  let latest: CommittedRootTurnEdge | undefined
  for (const item of commit?.publication?.items ?? []) {
    if (!isRootAgentJournalItem(item)) {
      continue
    }
    const turn = readAgentJournalTurn(item.body)
    if (!turn) {
      continue
    }
    const position = agentJournalItemPosition(item)
    if (!latest || compareAgentJournalPositions(position, latest.position) >= 0) {
      latest = { position, turn, recovered: item.recovered === true }
    }
  }
  return latest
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
    sidecarPromptSuggestions?: Pick<
      StructuredSidecarPromptSuggestionsHostHook,
      'interestChanged' | 'nativeEnabled'
    >
  },
  sessionId: string,
  wanted: boolean
): void {
  deps.adapter.promptSuggestionInterestChanged?.(
    sessionId,
    wanted && (deps.sidecarPromptSuggestions?.nativeEnabled?.() ?? true)
  )
  deps.sidecarPromptSuggestions?.interestChanged(sessionId, wanted)
}
