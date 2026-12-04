import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { AcpKeptUpdate } from '../process/acp-kept-agent-state'

export const ACP_KEPT_SERVER_STATE_FILE = '.orca-sessions.json'
const MAX_PROMPTS_PER_SESSION = 8
const MAX_WORK_IDS = 128
const TRACKED_UPDATES = new Set([
  'config_option_update',
  'current_mode_update',
  'available_commands_update'
])

const keptPromptSchema = lazyZodSchema(() =>
  z.object({
    requestId: z.int().positive(),
    clientMessageId: z.string().min(1),
    commandTurnId: z.string().min(1).optional(),
    sentAtSeq: z.int().nonnegative(),
    settledAtSeq: z.int().nonnegative().optional()
  })
)

const keptSessionSchema = lazyZodSchema(() =>
  z.object({
    chatId: z.string().min(1),
    workload: z.string().min(1),
    providerSessionId: z.string().min(1),
    startMethod: z.enum(['session/new', 'session/load', 'session/resume']),
    startResponse: z.record(z.string(), z.unknown()),
    updates: z
      .array(
        z.object({ sessionId: z.string().optional(), update: z.record(z.string(), z.unknown()) })
      )
      .max(8),
    modelId: z.string().nullable(),
    prompts: z.array(keptPromptSchema).max(MAX_PROMPTS_PER_SESSION),
    openWork: z.object({
      tasks: z.array(z.string()).max(MAX_WORK_IDS),
      subagents: z.array(z.string()).max(MAX_WORK_IDS)
    })
  })
)

const serverStateSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    specKey: z.string().min(1),
    accountKey: z.string().optional(),
    authenticatedMethods: z.array(z.string()).max(16),
    sessions: z.record(z.string(), keptSessionSchema)
  })
)

export type KeptAcpSharedPrompt = z.infer<typeof keptPromptSchema>
export type KeptAcpSharedSessionState = z.infer<typeof keptSessionSchema>
export type KeptAcpSharedServerState = z.infer<typeof serverStateSchema>

export async function loadAcpSharedServerKeepState(
  folderPath: string
): Promise<KeptAcpSharedServerState | null> {
  try {
    const raw = await readFile(join(folderPath, ACP_KEPT_SERVER_STATE_FILE), 'utf8')
    return serverStateSchema.safeParse(JSON.parse(raw)).data ?? null
  } catch {
    return null
  }
}

export class AcpSharedServerKeepStateStore {
  private readonly filePath: string
  private readonly state: KeptAcpSharedServerState
  private writing: Promise<void> | null = null
  private dirty = false
  private lastWriteFailed = false
  private disposed = false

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
  }

  get specKey(): string {
    return this.state.specKey
  }

  get accountKey(): string | undefined {
    return this.state.accountKey
  }

  isAuthenticated = (methodId: string): boolean =>
    this.state.authenticatedMethods.includes(methodId)

  recordAuthenticated(methodId: string): void {
    if (!this.isAuthenticated(methodId) && this.state.authenticatedMethods.length < 16) {
      this.state.authenticatedMethods.push(methodId)
      this.scheduleWrite()
    }
  }

  session = (chatId: string): KeptAcpSharedSessionState | undefined => this.state.sessions[chatId]
  allSessions = (): KeptAcpSharedSessionState[] => Object.values(this.state.sessions)

  recordSessionStart(input: {
    chatId: string
    workload: string
    providerSessionId: string
    startMethod: 'session/new' | 'session/load' | 'session/resume'
    startResponse: Record<string, unknown>
  }): void {
    this.state.sessions[input.chatId] = {
      ...input,
      updates: [],
      modelId: null,
      prompts: [],
      openWork: { tasks: [], subagents: [] }
    }
    this.scheduleWrite()
  }

  recordSessionUpdate(providerSessionId: string, update: Record<string, unknown>): void {
    const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : null
    const entry = kind && TRACKED_UPDATES.has(kind) ? this.byProvider(providerSessionId) : undefined
    if (!entry) {
      return
    }
    const next: AcpKeptUpdate = { sessionId: providerSessionId, update }
    const idx = entry.updates.findIndex((item) => item.update.sessionUpdate === kind)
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
    if (entry.prompts.length > MAX_PROMPTS_PER_SESSION) {
      entry.prompts.splice(0, entry.prompts.length - MAX_PROMPTS_PER_SESSION)
    }
    this.scheduleWrite()
  }

  recordPromptSettled(chatId: string, requestId: number, settledAtSeq: number): void {
    const prompt = this.state.sessions[chatId]?.prompts.find((p) => p.requestId === requestId)
    if (prompt && prompt.settledAtSeq === undefined) {
      prompt.settledAtSeq = settledAtSeq
      this.scheduleWrite()
    }
  }

  pruneAckedPrompts(ackedSeq: number): void {
    let changed = false
    for (const entry of Object.values(this.state.sessions)) {
      const before = entry.prompts.length
      entry.prompts = entry.prompts.filter(
        (p) => p.settledAtSeq === undefined || p.settledAtSeq > ackedSeq
      )
      changed ||= entry.prompts.length !== before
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
    entry.openWork = {
      tasks: open.tasks.slice(0, MAX_WORK_IDS),
      subagents: open.subagents.slice(0, MAX_WORK_IDS)
    }
    this.scheduleWrite()
  }

  removeSession(chatId: string): boolean {
    if (!(chatId in this.state.sessions)) {
      return false
    }
    delete this.state.sessions[chatId]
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
    if (this.disposed) {
      return !this.lastWriteFailed
    }
    if (force || this.dirty || this.lastWriteFailed) {
      this.scheduleWrite()
    }
    while (this.writing) {
      await this.writing
    }
    return !this.lastWriteFailed && !this.dirty
  }

  flush(): Promise<boolean> {
    return this.ensureDurable(true)
  }

  dispose(): void {
    this.disposed = true
    this.dirty = false
  }

  private byProvider(providerSessionId: string): KeptAcpSharedSessionState | undefined {
    return Object.values(this.state.sessions).find(
      (entry) => entry.providerSessionId === providerSessionId
    )
  }

  private scheduleWrite(): void {
    if (this.disposed) {
      return
    }
    this.dirty = true
    if (!this.writing) {
      this.writing = this.drainWrites().finally(() => {
        this.writing = null
      })
    }
  }

  private async drainWrites(): Promise<void> {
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
  }
}
