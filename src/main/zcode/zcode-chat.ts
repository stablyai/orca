import { z } from 'zod'
import type { AcpJsonRpcPeer } from '../acp/transport/acp-json-rpc-peer'
import {
  buildZcodeConfigOptions,
  parseZcodeSubscribeSnapshot,
  ZCODE_SELECTABLE_MODE_SET,
  zcodeAddressSchema,
  zcodePermissionAnswerSchema,
  zcodePermissionRequestSchema,
  zcodePromptSchema,
  zcodeSendReplySchema,
  zcodeSessionSchema,
  zcodeSetConfigOptionSchema,
  type StoredZcodeModel
} from './zcode-protocol'
import { dispatchZcodeSessionEvent, type ActiveZcodeTurn } from './zcode-events'

const stop = (stopReason: 'end_turn' | 'cancelled') => ({ stopReason })

export class ZcodeChat {
  private id?: string
  private turn?: ActiveZcodeTurn
  private ignoredTurns = new Set<string>()
  private models = new Map<string, StoredZcodeModel>()
  private currentModelId?: string
  private currentThoughtLevel?: string
  private currentMode = 'unknown'
  constructor(
    private readonly host: AcpJsonRpcPeer,
    private readonly server: AcpJsonRpcPeer
  ) {}

  close(): void {
    this.turn?.reject(new Error('ZCode disconnected'))
    this.turn = undefined
    this.id = undefined
    this.models.clear()
    this.ignoredTurns.clear()
  }

  private configOptions() {
    return buildZcodeConfigOptions({
      models: this.models,
      currentModelId: this.currentModelId,
      currentThoughtLevel: this.currentThoughtLevel,
      currentMode: this.currentMode
    })
  }

  async request(method: string, params: unknown): Promise<unknown> {
    if (method === 'initialize') {
      return { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] }
    }
    if (method === 'session/new' || method === 'session/load') {
      const { cwd } = z.object({ cwd: z.string().min(1) }).parse(params)
      const resume =
        method === 'session/load' ? zcodeAddressSchema.parse(params).sessionId : undefined
      return this.open(cwd, resume)
    }
    const { sessionId } = zcodeAddressSchema.parse(params)
    if (method === 'session/close') {
      if (sessionId !== this.id) {
        return {}
      }
      this.id = undefined
      this.models.clear()
      this.turn?.reject(new Error('ZCode session closed'))
      this.turn = undefined
      await this.server.request('session/close', { sessionId }).catch(() => {})
      return {}
    }
    if (sessionId !== this.id || this.turn) {
      throw new Error('ZCode session is not ready')
    }
    if (method === 'session/set_model') {
      await this.applyModel(sessionId, z.object({ modelId: z.string() }).parse(params).modelId)
      return {}
    }
    if (method === 'session/set_config_option') {
      return { configOptions: await this.applyConfigOption(sessionId, params) }
    }
    if (method === 'session/prompt') {
      return this.prompt(sessionId, params)
    }
    throw new Error('Unsupported ZCode operation')
  }

  private async applyConfigOption(sessionId: string, params: unknown) {
    const { configId, value } = zcodeSetConfigOptionSchema.parse(params)
    if (configId === 'model') {
      await this.applyModel(sessionId, value)
    } else if (configId === 'thought_level') {
      const active = this.currentModelId ? this.models.get(this.currentModelId) : undefined
      if (!active || !active.levels.some((entry) => entry.value === value)) {
        throw new Error('Unknown ZCode reasoning effort')
      }
      await this.server.request('session/setThoughtLevel', {
        sessionId,
        thoughtLevel: value,
        persistAsWorkspaceLastUsed: false
      })
      this.currentThoughtLevel = value
    } else if (configId === 'mode') {
      if (!ZCODE_SELECTABLE_MODE_SET.has(value)) {
        throw new Error('Unknown ZCode permission mode')
      }
      await this.server.request('session/setMode', { sessionId, mode: value })
      this.currentMode = value
    } else {
      throw new Error(`Unsupported ZCode config option: ${configId}`)
    }
    return this.configOptions()
  }

  private async applyModel(sessionId: string, value: string): Promise<void> {
    const stored = this.models.get(value)
    if (!stored) {
      throw new Error('Unknown ZCode model')
    }
    const nextLevel =
      this.currentThoughtLevel &&
      stored.levels.some((entry) => entry.value === this.currentThoughtLevel)
        ? this.currentThoughtLevel
        : stored.defaultLevel
    await this.server.request('session/setModel', {
      sessionId,
      model: nextLevel ? { ...stored.ref, options: { reasoningLevel: nextLevel } } : stored.ref,
      persistAsWorkspaceLastUsed: false
    })
    this.currentModelId = value
    this.currentThoughtLevel = nextLevel
  }

  private prompt(sessionId: string, params: unknown): Promise<ReturnType<typeof stop>> {
    const parsed = zcodePromptSchema.safeParse(params)
    if (!parsed.success) {
      throw new Error('ZCode chats only support text prompts')
    }
    const content = parsed.data.prompt.map((item) => item.text).join('\n')
    return new Promise<ReturnType<typeof stop>>((resolve, reject) => {
      const turn: ActiveZcodeTurn = { emittedText: false, resolve, reject }
      this.turn = turn
      void this.server
        .request('session/send', { sessionId, content })
        .then((reply) => {
          const accepted = zcodeSendReplySchema.safeParse(reply)
          if (!accepted.success) {
            throw new Error('ZCode refused the prompt')
          }
          if (this.turn === turn && accepted.data.turnId) {
            turn.turnId = accepted.data.turnId
          }
        })
        .catch((error: unknown) => {
          if (this.turn === turn) {
            this.turn = undefined
            reject(error instanceof Error ? error : new Error('ZCode could not start the turn'))
          }
        })
    })
  }

  private async open(cwd: string, resume?: string) {
    if (this.id) {
      throw new Error('ZCode already has an open session')
    }
    const workspace = { workspaceKey: cwd, workspacePath: cwd }
    // ZCode's `build` mode asks before edits/commands; Orca switches live via permissionModeConfig.
    const created = await this.server.request(
      resume ? 'session/resume' : 'session/create',
      resume
        ? { sessionId: resume, workspace }
        : { workspace, persistence: 'deferred', mode: 'build', titleGenerationEnabled: false }
    )
    let sessionId: string | undefined
    try {
      sessionId = zcodeSessionSchema.parse(created).session.sessionId
      if (resume && resume !== sessionId) {
        throw new Error('ZCode did not resume the requested chat')
      }
      // Omit afterSeq so resumed chats fetch only the snapshot rather than full event history.
      const subscription = await this.server.request('session/subscribe', {
        sessionId,
        deliveryKind: 'desktop-continuous',
        includeSnapshot: true
      })
      const parsed = parseZcodeSubscribeSnapshot(subscription)
      this.id = sessionId
      this.models = parsed.models
      this.currentModelId = parsed.currentModelId
      this.currentThoughtLevel = parsed.currentThoughtLevel
      this.currentMode = parsed.currentMode
      return {
        sessionId,
        models: { currentModelId: parsed.currentModelId, availableModels: parsed.availableModels },
        configOptions: this.configOptions()
      }
    } catch (error) {
      if (sessionId) {
        await this.server
          .request('session/close', { sessionId }, { timeoutMs: 1000 })
          .catch(() => {})
      }
      throw error
    }
  }

  notify(method: string, params: unknown): void {
    if (
      method !== 'session/cancel' ||
      !this.turn ||
      zcodeAddressSchema.safeParse(params).data?.sessionId !== this.id
    ) {
      return
    }
    const turn = this.turn
    if (turn.turnId) {
      this.ignoredTurns.add(turn.turnId)
    }
    void this.server
      .request('session/stop', { sessionId: this.id })
      .then(() => {
        if (this.turn === turn) {
          if (turn.turnId) {
            this.ignoredTurns.add(turn.turnId)
          }
          this.turn = undefined
          turn.resolve(stop('cancelled'))
        }
      })
      .catch(() => this.server.close())
  }

  async serverRequest(method: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
    if (method === 'session/requestRuntimePreferences') {
      return {
        nativeSearchEnhancementsEnabled: false,
        memoryEnabled: false,
        askUserQuestionAutoResolutionEnabled: false
      }
    }
    if (method !== 'interaction/requestPermission') {
      throw new Error('Unsupported ZCode request')
    }
    const ask = zcodePermissionRequestSchema.safeParse(params).data
    const toolCallId = ask?.toolCallId ?? ask?.requestId
    if (!ask || !toolCallId || ask.sessionId !== this.id || !this.turn || signal?.aborted) {
      return { decision: 'deny' }
    }
    const turn = this.turn
    let onAbort: (() => void) | undefined
    try {
      const request = this.host.request('session/request_permission', {
        sessionId: this.id,
        toolCall: { toolCallId, title: ask.toolName, rawInput: ask.input },
        options: [
          { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'deny', name: 'Deny', kind: 'reject_once' }
        ]
      })
      const answer = signal
        ? await Promise.race([
            request,
            new Promise<never>((_, reject) => {
              onAbort = () => reject(new Error('Permission request cancelled'))
              signal.addEventListener('abort', onAbort, { once: true })
            })
          ])
        : await request
      const allowed = zcodePermissionAnswerSchema.safeParse(answer).success
      return { decision: allowed && !signal?.aborted && turn === this.turn ? 'allow' : 'deny' }
    } catch {
      return { decision: 'deny' }
    } finally {
      if (signal && onAbort) {
        signal.removeEventListener('abort', onAbort)
      }
    }
  }

  private emitUpdate(update: Record<string, unknown>): void {
    if (!this.id) {
      return
    }
    void this.host
      .notify('session/update', { sessionId: this.id, update })
      .catch(() => this.host.close())
  }

  event(method: string, params: unknown): void {
    if (method !== 'session/event') {
      return
    }
    dispatchZcodeSessionEvent(params, {
      sessionId: this.id,
      turn: this.turn,
      ignoredTurns: this.ignoredTurns,
      clearTurn: () => {
        this.turn = undefined
      },
      emitUpdate: (update) => this.emitUpdate(update)
    })
  }
}
