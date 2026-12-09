import { replayVibeHistory } from './vibe-replay-history'
import {
  vibeObject,
  vibeObjects,
  vibeString,
  vibeNumber,
  type VibeObject,
  type VibeRequest
} from './vibe-wire-values'
import type { PromptResponse } from '../acp/generated/acp-protocol.generated'
import type { AcpAgentConnectionOptions } from '../acp/process/acp-agent-connection'
import { AcpAgentError } from '../acp/transport/acp-errors'
import { randomUUID } from 'node:crypto'
import {
  vibeConfigOptions,
  vibeMcpServers,
  vibePromptContent,
  vibePromptBlocks
} from './vibe-session-options'
import type { VibeAppServerState } from './vibe-app-server-state'
export class VibeAppServerCalls {
  constructor(
    private readonly state: VibeAppServerState,
    private readonly request: VibeRequest,
    private readonly options: AcpAgentConnectionOptions,
    private readonly initialized: () => Promise<void>,
    private readonly notification: (method: string, value: unknown) => void
  ) {}
  async call(method: string, params: VibeObject, timeoutMs: number | null): Promise<unknown> {
    if (method === 'initialize') {
      const initialized = vibeObject(
        await this.request('initialize', {
          clientInfo: {
            ...(this.options.clientInfo ?? { name: 'orca', version: '1' }),
            entrypoint: 'programmatic'
          },
          capabilities: { childSessionEvents: true, callbackKinds: ['approval', 'user_input'] }
        })
      )
      await this.initialized()
      return {
        protocolVersion: 1,
        agentInfo: initialized.serverInfo,
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: true, embeddedContext: true },
          mcpCapabilities: { http: true },
          sessionCapabilities: { fork: {}, list: {}, resume: {} }
        }
      }
    }
    if (['session/new', 'session/load', 'session/resume'].includes(method)) {
      this.state.opening = true
      try {
        const agentConfig = {
          cwd: params.cwd,
          workspaceRoots: params.additionalDirectories ?? [],
          mcpServers: vibeMcpServers(params.mcpServers),
          approvalPolicy: 'ask'
        }
        const reply = vibeObject(
          await this.request(method === 'session/new' ? 'session/start' : 'session/resume', {
            agentConfig,
            ...(params.sessionId ? { sessionId: params.sessionId } : {})
          })
        )
        this.state.adopt(vibeObject(reply.state))
        if (method !== 'session/new') {
          await replayVibeHistory(this.state, this.request, vibeString(this.state.session.id))
        }
        const runtime = await this.readRuntime()
        const skills = vibeObjects(runtime.skills)
        this.state.update({
          sessionUpdate: 'available_commands_update',
          availableCommands: [
            { name: 'compact', description: 'Compact this conversation' },
            ...skills
              .filter(
                (skill) =>
                  skill.enabled !== false && skill.active !== false && skill.userInvocable !== false
              )
              .map((skill) => ({
                name: vibeString(skill.name),
                description: vibeString(skill.description)
              }))
          ]
        })
        return {
          sessionId: this.state.session.id,
          configOptions: vibeConfigOptions(runtime, this.state.session)
        }
      } finally {
        this.state.opening = false
        // The base runtime commits session identity before it accepts notifications.
        queueMicrotask(() => {
          for (const [name, event] of this.state.pendingEvents.splice(0)) {
            this.notification(name, event)
          }
        })
      }
    }
    if (method === 'session/prompt') {
      return this.runPrompt(params)
    }
    if (
      method === 'session/set_config_option' ||
      method === 'session/set_model' ||
      method === 'session/set_mode'
    ) {
      const key = params.configId ?? (method === 'session/set_mode' ? 'mode' : 'model')
      const value = params.value ?? params.modelId ?? params.modeId
      const sessionId = this.state.session.id
      let runtime: VibeObject
      if (key === 'mode') {
        const written = vibeObject(
          await this.request(
            'session/approvalPolicy/update',
            { sessionId, approvalPolicy: value },
            { timeoutMs }
          )
        )
        runtime = vibeObject(written.runtime)
        if (
          written.status === 'pending' ||
          vibeObject(runtime.activeApprovalPolicy).name !== value
        ) {
          throw new Error('Vibe did not confirm the requested permission mode')
        }
      } else {
        const written = vibeObject(
          await this.request(
            'config/model/write',
            {
              sessionId,
              sessionOnly: true,
              ...(key === 'model' ? { modelAlias: value } : { reasoningEffort: value })
            },
            { timeoutMs }
          )
        )
        if (written.rejected || (Array.isArray(written.failures) && written.failures.length)) {
          throw new AcpAgentError(
            -32602,
            String(written.reason ?? 'Vibe refused this model configuration')
          )
        }
        runtime = await this.readRuntime()
        const active = vibeObject(vibeObject(runtime.config).activeModel)
        this.state.session.model = active.alias
        this.state.session.reasoningEffort = active.thinking
        if ((key === 'model' ? active.alias : active.thinking) !== value) {
          throw new AcpAgentError(-32602, 'Vibe did not apply the requested model configuration')
        }
      }
      return { configOptions: vibeConfigOptions(runtime, this.state.session) }
    }
    if (method === 'session/fork') {
      const reply = vibeObject(
        await this.request('session/fork', {
          sourceSessionId: params.sessionId,
          attach: false,
          agentConfig: { cwd: params.cwd }
        })
      )
      return { sessionId: vibeObject(vibeObject(reply.state).session).id }
    }
    if (method === 'session/list') {
      const reply = vibeObject(
        await this.request(method, {
          ...(params.cwd ? { cwd: params.cwd } : {}),
          ...(params.cursor ? { cursor: params.cursor } : {})
        })
      )
      return {
        sessions: vibeObjects(reply.sessions).map((s) => ({
          sessionId: s.id,
          cwd: s.cwd,
          title: s.title,
          updatedAt: new Date(vibeNumber(s.updatedAt)).toISOString()
        })),
        nextCursor: reply.nextCursor
      }
    }
    return this.request(method, params, { timeoutMs })
  }

  private async readRuntime(): Promise<VibeObject> {
    const reply = vibeObject(
      await this.request('runtime/read', { sessionId: this.state.session.id })
    )
    return vibeObject(reply.runtime)
  }

  async cancel(): Promise<void> {
    const sessionId = vibeString(this.state.session.id)
    const turn = this.state.activeTurns.get(sessionId)
    if (turn) {
      await this.request('turn/interrupt', { sessionId, expectedTurnId: turn })
    } else if (this.state.pendingTurn) {
      this.state.pendingTurn.cancelRequested = true
    }
  }

  private async runPrompt(params: VibeObject): Promise<PromptResponse> {
    if (this.state.pendingTurn) {
      throw new AcpAgentError(-32002, 'A Vibe turn is already running')
    }
    const prompt = vibePromptBlocks(params.prompt)
    const text = prompt
      .filter((p) => p.type === 'text')
      .map((p) => p.text)
      .join('\n')
    if (/^\/compact(?:\s|$)/.test(text)) {
      const reply = vibeObject(
        await this.request('session/compact', {
          sessionId: this.state.session.id,
          extraInstructions: text.slice('/compact'.length).trim()
        })
      )
      this.state.adopt(vibeObject(reply.state))
      this.state.update({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: String(reply.summary ?? 'Conversation compacted.') }
      })
      return { stopReason: 'end_turn' }
    }
    const completion = Promise.withResolvers<PromptResponse>()
    const pending: NonNullable<VibeAppServerState['pendingTurn']> = completion
    this.state.pendingTurn = pending
    void completion.promise.catch(() => {})
    try {
      const promptId = vibeString(vibeObject(params._meta ?? {}).promptId ?? randomUUID())
      this.state.pendingPromptId = promptId
      const active = this.state.activeTurns.get(vibeString(this.state.session.id))
      pending.turnId = active
      const reply = vibeObject(
        await this.request(active ? 'turn/steer' : 'turn/start', {
          sessionId: this.state.session.id,
          message: vibePromptContent(prompt),
          clientUserMessageId: promptId,
          idempotencyKey: promptId,
          ...(active ? { expectedTurnId: active } : {})
        })
      )
      if (this.state.pendingTurn !== pending) {
        return await completion.promise
      }
      if (active) {
        this.state.turnIdentities.set(active, promptId)
      } else {
        const turn = vibeObject(reply.turn)
        pending.turnId = vibeString(turn.id)
        this.state.turnIdentities.set(vibeString(turn.id), promptId)
        if (turn.status === 'in_progress') {
          this.state.activeTurns.set(vibeString(this.state.session.id), vibeString(turn.id))
          if (pending.cancelRequested) {
            await this.request('turn/interrupt', {
              sessionId: this.state.session.id,
              expectedTurnId: turn.id
            })
          }
        }
      }
    } catch (error) {
      completion.reject(error)
      if (this.state.pendingTurn === pending) {
        this.state.pendingTurn = undefined
        this.state.pendingPromptId = undefined
      }
    }
    return completion.promise
  }
}
