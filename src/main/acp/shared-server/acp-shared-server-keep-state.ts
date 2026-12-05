import { join } from 'node:path'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { AcpKeptUpdate } from '../process/acp-kept-agent-state'
import {
  ACP_KEPT_SERVER_STATE_FILE,
  MAX_KEPT_WORK_IDS,
  type KeptAcpSharedPrompt,
  type KeptAcpSharedServerState,
  type KeptAcpSharedSessionState
} from './acp-shared-server-keep-schema'

export {
  ACP_KEPT_SERVER_STATE_FILE,
  loadAcpSharedServerKeepState,
  type KeptAcpSharedPrompt,
  type KeptAcpSharedServerState,
  type KeptAcpSharedSessionState
} from './acp-shared-server-keep-schema'

const WRITE_COALESCE_MS = 250
const TRACKED_UPDATES = new Set([
  'config_option_update',
  'current_mode_update',
  'available_commands_update'
])

const sameStrings = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((item, idx) => item === b[idx])

export class AcpSharedServerKeepStateStore {
  private readonly filePath: string
  private readonly state: KeptAcpSharedServerState
  private readonly byProviderId = new Map<string, KeptAcpSharedSessionState>()
  private readonly settledPromptSessions = new Set<string>()
  private writing: Promise<void> | null = null
  private writeTimer: ReturnType<typeof setTimeout> | null = null
  private dirty = false
  private lastWriteFailed = false
  private disposed = false
  private discardedOnDispose = false

  constructor(
    folderPath: string,
    initial: { specKey: string; accountKey?: string } | KeptAcpSharedServerState,
    private readonly logger?: StructuredAgentSessionLogger
  ) {
    this.filePath = join(folderPath, ACP_KEPT_SERVER_STATE_FILE)
    this.state =
      'version' in initial
        ? structuredClone(initial)
        : {
            version: 1,
            specKey: initial.specKey,
            ...(initial.accountKey === undefined ? {} : { accountKey: initial.accountKey }),
            authenticatedMethods: [],
            sessions: {}
          }
    for (const entry of Object.values(this.state.sessions)) {
      this.byProviderId.set(entry.providerSessionId, entry)
      if (entry.prompts.some((p) => p.settledAtSeq !== undefined)) {
        this.settledPromptSessions.add(entry.chatId)
      }
    }
  }

  get specKey(): string {
    return this.state.specKey
  }

  get accountKey(): string | undefined {
    return this.state.accountKey
  }

  isAuthenticated = (methodId: string): boolean =>
    this.state.authenticatedMethods.includes(methodId)

  session = (chatId: string): KeptAcpSharedSessionState | undefined => this.state.sessions[chatId]
  chatIdForProvider = (providerSessionId: string): string | undefined =>
    this.byProviderId.get(providerSessionId)?.chatId
  allSessions = (): KeptAcpSharedSessionState[] => Object.values(this.state.sessions)

  recordAuthenticated(methodId: string): void {
    if (!this.isAuthenticated(methodId) && this.state.authenticatedMethods.length < 16) {
      this.state.authenticatedMethods.push(methodId)
      this.scheduleWrite()
    }
  }

  recordSessionStart(
    input: Pick<
      KeptAcpSharedSessionState,
      'chatId' | 'workload' | 'providerSessionId' | 'startMethod' | 'startResponse'
    >
  ): void {
    const prev = this.state.sessions[input.chatId]
    if (prev && this.byProviderId.get(prev.providerSessionId) === prev) {
      this.byProviderId.delete(prev.providerSessionId)
    }
    const entry: KeptAcpSharedSessionState = {
      ...input,
      updates: [],
      modelId: null,
      prompts: [],
      openWork: { tasks: [], subagents: [] }
    }
    this.state.sessions[input.chatId] = entry
    this.byProviderId.set(input.providerSessionId, entry)
    this.settledPromptSessions.delete(input.chatId)
    this.scheduleWrite()
  }

  recordSessionUpdate(providerSessionId: string, update: Record<string, unknown>): void {
    const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : null
    const entry =
      kind && TRACKED_UPDATES.has(kind) ? this.byProviderId.get(providerSessionId) : undefined
    if (!entry) {
      return
    }
    const next: AcpKeptUpdate = { sessionId: providerSessionId, update }
    const idx = entry.updates.findIndex((item) => item.update.sessionUpdate === kind)
    if (idx !== -1 && JSON.stringify(entry.updates[idx]) === JSON.stringify(next)) {
      return
    }
    if (idx === -1) {
      entry.updates.push(next)
    } else {
      entry.updates[idx] = next
    }
    this.scheduleWrite()
  }

  recordModelChange(chatId: string, modelId: string): void {
    const entry = this.state.sessions[chatId]
    if (entry && entry.modelId !== modelId) {
      entry.modelId = modelId
      this.scheduleWrite()
    }
  }

  recordConfigOptions(chatId: string, configOptions: unknown[]): void {
    const entry = this.state.sessions[chatId]
    if (entry) {
      this.recordSessionUpdate(entry.providerSessionId, {
        sessionUpdate: 'config_option_update',
        configOptions
      })
    }
  }

  recordPromptStart(chatId: string, prompt: KeptAcpSharedPrompt): void {
    const entry = this.state.sessions[chatId]
    if (!entry) {
      return
    }
    entry.prompts = entry.prompts.filter((p) => p.requestId !== prompt.requestId)
    entry.prompts.push(prompt)
    this.scheduleWrite()
  }

  recordPromptSettled(chatId: string, requestId: number, settledAtSeq: number): void {
    const prompt = this.state.sessions[chatId]?.prompts.find((p) => p.requestId === requestId)
    if (prompt && prompt.settledAtSeq === undefined) {
      prompt.settledAtSeq = settledAtSeq
      this.settledPromptSessions.add(chatId)
      this.scheduleWrite()
    }
  }

  pruneAckedPrompts(ackedSeq: number): void {
    if (this.settledPromptSessions.size === 0) {
      return
    }
    let changed = false
    for (const chatId of this.settledPromptSessions) {
      const entry = this.state.sessions[chatId]
      if (!entry) {
        this.settledPromptSessions.delete(chatId)
        continue
      }
      const before = entry.prompts.length
      entry.prompts = entry.prompts.filter(
        (p) => p.settledAtSeq === undefined || p.settledAtSeq > ackedSeq
      )
      changed ||= entry.prompts.length !== before
      if (!entry.prompts.some((p) => p.settledAtSeq !== undefined)) {
        this.settledPromptSessions.delete(chatId)
      }
    }
    if (changed) {
      this.scheduleWrite()
    }
  }

  recordOpenWork(
    chatId: string,
    open: { tasks: readonly string[]; subagents: readonly string[] }
  ): void {
    const entry = this.state.sessions[chatId]
    if (!entry) {
      return
    }
    const tasks = open.tasks.slice(0, MAX_KEPT_WORK_IDS)
    const subagents = open.subagents.slice(0, MAX_KEPT_WORK_IDS)
    if (
      sameStrings(entry.openWork.tasks, tasks) &&
      sameStrings(entry.openWork.subagents, subagents)
    ) {
      return
    }
    entry.openWork = { tasks, subagents }
    this.scheduleWrite()
  }

  removeSession(chatId: string): boolean {
    const entry = this.state.sessions[chatId]
    if (!entry) {
      return false
    }
    delete this.state.sessions[chatId]
    if (this.byProviderId.get(entry.providerSessionId) === entry) {
      this.byProviderId.delete(entry.providerSessionId)
    }
    this.settledPromptSessions.delete(chatId)
    this.scheduleWrite()
    return true
  }

  mergedOpenWork(): { tasks: string[]; subagents: string[] } {
    const tasks = new Set<string>()
    const subagents = new Set<string>()
    for (const entry of Object.values(this.state.sessions)) {
      entry.openWork.tasks.forEach((id) => tasks.add(id))
      entry.openWork.subagents.forEach((id) => subagents.add(id))
    }
    return { tasks: [...tasks], subagents: [...subagents] }
  }

  /** Flushes pending or failed writes; returns false when state could not be persisted. */
  async ensureDurable(force: boolean): Promise<boolean> {
    if (!this.disposed && (force || this.dirty || this.lastWriteFailed)) {
      this.dirty = true
      this.startWrite()
    }
    while (this.writing) {
      await this.writing
    }
    return !this.lastWriteFailed && !this.dirty && !this.discardedOnDispose
  }

  flush = (): Promise<boolean> => this.ensureDurable(true)

  dispose(): void {
    this.clearWriteTimer()
    if (this.dirty) {
      this.discardedOnDispose = true
      this.dirty = false
    }
    this.disposed = true
  }

  private clearWriteTimer(): void {
    if (this.writeTimer) {
      clearTimeout(this.writeTimer)
      this.writeTimer = null
    }
  }

  private scheduleWrite(): void {
    if (this.disposed) {
      return
    }
    this.dirty = true
    if (!this.writing && !this.writeTimer) {
      this.writeTimer = setTimeout(() => {
        this.writeTimer = null
        this.startWrite()
      }, WRITE_COALESCE_MS)
      this.writeTimer.unref?.()
    }
  }

  private startWrite(): void {
    this.clearWriteTimer()
    if (!this.disposed && this.dirty && !this.writing) {
      this.writing = this.drainWrites()
    }
  }

  private async drainWrites(): Promise<void> {
    try {
      while (this.dirty && !this.disposed) {
        this.dirty = false
        try {
          await writeFileDurable(
            durableWriteTempPath(this.filePath),
            this.filePath,
            JSON.stringify(this.state),
            0o600
          )
          this.lastWriteFailed = false
        } catch (error) {
          this.lastWriteFailed = true
          this.logger?.warn('ACP kept shared-server state write failed', {
            scope: 'acp-kept-temp',
            path: this.filePath,
            error
          })
        }
      }
    } finally {
      this.writing = null
      if (this.dirty && !this.disposed) {
        this.scheduleWrite()
      }
    }
  }
}
