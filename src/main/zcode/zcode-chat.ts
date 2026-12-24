import { z } from 'zod'
import type { AcpJsonRpcPeer } from '../acp/transport/acp-json-rpc-peer'
import {
  mapZcodeToolUpdate,
  zcodeAddressSchema,
  zcodeModelId,
  zcodePermissionAnswerSchema,
  zcodePermissionRequestSchema,
  zcodePromptSchema,
  zcodeSendReplySchema,
  zcodeSessionEventSchema,
  zcodeSessionSchema,
  zcodeSnapshotSchema,
  zcodeTextDeltaSchema,
  zcodeTurnCompletedSchema,
  zcodeTurnFailedSchema,
  type ZcodeModelRef
} from './zcode-protocol'

const stop = (stopReason: 'end_turn' | 'cancelled') => ({ stopReason })

type ActiveTurn = {
  turnId?: string
  emittedText: boolean
  resolve: (result: ReturnType<typeof stop>) => void
  reject: (error: Error) => void
}
type StoredModel = { ref: ZcodeModelRef; reasoningLevel?: string }

export class ZcodeChat {
  private id?: string
  private turn?: ActiveTurn
  private ignoredTurns = new Set<string>()
  private models = new Map<string, StoredModel>()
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
      const value = z.object({ modelId: z.string() }).parse(params).modelId
      const stored = this.models.get(value)
      if (!stored) {
        throw new Error('Unknown ZCode model')
      }
      await this.server.request('session/setModel', {
        sessionId,
        model: stored.reasoningLevel
          ? { ...stored.ref, options: { reasoningLevel: stored.reasoningLevel } }
          : stored.ref
      })
      return {}
    }
    if (method === 'session/prompt') {
      const parsed = zcodePromptSchema.safeParse(params)
      if (!parsed.success) {
        throw new Error('ZCode chats only support text prompts')
      }
      const content = parsed.data.prompt.map((item) => item.text).join('\n')
      return new Promise<ReturnType<typeof stop>>((resolve, reject) => {
        const turn: ActiveTurn = { emittedText: false, resolve, reject }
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
    throw new Error('Unsupported ZCode operation')
  }

  private async open(cwd: string, resume?: string) {
    if (this.id) {
      throw new Error('ZCode already has an open session')
    }
    const workspace = { workspaceKey: cwd, workspacePath: cwd }
    // ZCode's `build` mode asks before edits/commands; `guarded` bypasses approvals like yolo.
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
      return await this.subscribe(sessionId, Boolean(resume))
    } catch (error) {
      if (sessionId) {
        await this.server
          .request('session/close', { sessionId }, { timeoutMs: 1000 })
          .catch(() => {})
      }
      throw error
    }
  }

  private async subscribe(sessionId: string, resumed: boolean) {
    // Omit afterSeq so resumed chats fetch only the snapshot rather than full event history.
    const subscription = await this.server.request('session/subscribe', {
      sessionId,
      deliveryKind: 'desktop-continuous',
      includeSnapshot: true
    })
    const {
      snapshot: { settings }
    } = zcodeSnapshotSchema.parse(subscription)
    const currentMode = settings.mode?.current
    // Preserve a saved `plan` mode on resume, while downgrading elevated modes to Ask (`build`).
    if (currentMode && currentMode !== 'build' && (!resumed || currentMode !== 'plan')) {
      await this.server.request('session/setMode', { sessionId, mode: 'build' })
    }
    const enabled = settings.model.available.filter((row) => !row.disabledReason)
    const rows = new Map(enabled.map((row) => [zcodeModelId(row.ref), row]))
    const currentId = settings.model.current ? zcodeModelId(settings.model.current) : undefined
    if (!currentId || !rows.has(currentId)) {
      throw new Error('ZCode has no model configured')
    }
    this.id = sessionId
    const availableModels = Array.from(rows.values()).map(({ ref, label, providerLabel }) => ({
      modelId: zcodeModelId(ref),
      name: label,
      description: providerLabel
    }))
    this.models = new Map(
      enabled.map((row) => [
        zcodeModelId(row.ref),
        { ref: row.ref, reasoningLevel: row.reasoning?.defaultLevel }
      ])
    )
    return { sessionId, models: { currentModelId: currentId, availableModels } }
  }

  notify(method: string, params: unknown): void {
    if (
      method === 'session/cancel' &&
      this.turn &&
      zcodeAddressSchema.safeParse(params).data?.sessionId === this.id
    ) {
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
  }

  async serverRequest(method: string, params: unknown): Promise<unknown> {
    if (method === 'session/requestRuntimePreferences') {
      return {
        nativeSearchEnhancementsEnabled: false,
        memoryEnabled: false,
        askUserQuestionAutoResolutionEnabled: false
      }
    }
    if (method === 'interaction/requestPermission') {
      const ask = zcodePermissionRequestSchema.safeParse(params).data
      const toolCallId = ask?.toolCallId ?? ask?.requestId
      if (!ask || !toolCallId || ask.sessionId !== this.id || !this.turn) {
        return { decision: 'deny' }
      }
      const turn = this.turn
      try {
        const answer = await this.host.request('session/request_permission', {
          sessionId: this.id,
          toolCall: { toolCallId, title: ask.toolName, rawInput: ask.input },
          options: [
            { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
            { optionId: 'deny', name: 'Deny', kind: 'reject_once' }
          ]
        })
        const allowed = zcodePermissionAnswerSchema.safeParse(answer).success
        return { decision: allowed && turn === this.turn ? 'allow' : 'deny' }
      } catch {
        return { decision: 'deny' }
      }
    }
    throw new Error('Unsupported ZCode request')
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
    const event = zcodeSessionEventSchema.safeParse(params).data
    if (!event || event.sessionId !== this.id) {
      return
    }
    if (event.turnId && this.ignoredTurns.has(event.turnId)) {
      if (event.type === 'turn.completed' || event.type === 'turn.failed') {
        this.ignoredTurns.delete(event.turnId)
      }
      return
    }
    if (!this.turn) {
      return
    }
    if (event.type === 'turn.started' && event.turnId && !this.turn.turnId) {
      this.turn.turnId = event.turnId
      return
    }
    if (event.turnId && this.turn.turnId && event.turnId !== this.turn.turnId) {
      return
    }
    if (event.type === 'model.streaming') {
      const delta = zcodeTextDeltaSchema.safeParse(event.payload).data
      if (delta) {
        this.turn.emittedText = true
        this.emitUpdate({
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: delta.delta }
        })
      }
    } else if (event.type === 'tool.updated') {
      const update = mapZcodeToolUpdate(event.payload)
      if (update) {
        this.emitUpdate(update)
      }
    } else if (event.type === 'turn.completed') {
      const turn = this.turn
      this.turn = undefined
      const done = zcodeTurnCompletedSchema.safeParse(event.payload).data
      if (done?.resultType === 'cancelled') {
        turn.resolve(stop('cancelled'))
      } else if (done?.resultType && done.resultType !== 'success') {
        turn.reject(new Error(`ZCode turn ended with ${done.resultType}`))
      } else {
        if (!turn.emittedText && done?.response) {
          this.emitUpdate({
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: done.response }
          })
        }
        turn.resolve(stop('end_turn'))
      }
    } else if (event.type === 'turn.failed') {
      const turn = this.turn
      this.turn = undefined
      const failed = zcodeTurnFailedSchema.safeParse(event.payload).data
      turn.reject(new Error(failed?.error.detail || failed?.error.message || 'ZCode turn failed'))
    }
  }
}
