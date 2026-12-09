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
          clientInfo: this.options.clientInfo ?? { name: 'orca', version: '1' },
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
        this.state.config = vibeObject(
          vibeObject(await this.request('config/read', { sessionId: this.state.session.id })).config
        )
        const skills = vibeObjects(
          vibeObject(await this.request('skills/list', { sessionId: this.state.session.id })).skills
        )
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
          configOptions: vibeConfigOptions(this.state.config, this.state.session)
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
      if (key === 'mode') {
        await this.request(
          'session/approvalPolicy/update',
          { sessionId, approvalPolicy: value },
          { timeoutMs }
        )
        this.state.session.approvalPolicy = { name: value }
      } else {
        await this.request(
          'config/model/write',
          {
            sessionId,
            sessionOnly: true,
            ...(key === 'model' ? { modelAlias: value } : { reasoningEffort: value })
          },
          { timeoutMs }
        )
        this.state.session[key === 'model' ? 'model' : 'reasoningEffort'] = value
      }
      this.state.config = vibeObject(
        vibeObject(await this.request('config/read', { sessionId })).config
      )
      return { configOptions: vibeConfigOptions(this.state.config, this.state.session) }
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
    let rejectTurn: (error: unknown) => void = () => {}
    const completion = new Promise<PromptResponse>((resolve, reject) => {
      this.state.pendingTurn = { resolve, reject }
      rejectTurn = reject
    })
    void completion.catch(() => {})
    try {
      const promptId = vibeString(vibeObject(params._meta ?? {}).promptId ?? randomUUID())
      this.state.pendingPromptId = promptId
      const active = this.state.activeTurns.get(vibeString(this.state.session.id))
      const reply = vibeObject(
        await this.request(active ? 'turn/steer' : 'turn/start', {
          sessionId: this.state.session.id,
          message: vibePromptContent(prompt),
          clientUserMessageId: promptId,
          idempotencyKey: promptId,
          ...(active ? { expectedTurnId: active } : {})
        })
      )
      if (active) {
        this.state.turnIdentities.set(active, promptId)
      } else {
        const turn = vibeObject(reply.turn)
        this.state.turnIdentities.set(vibeString(turn.id), promptId)
        if (turn.status === 'in_progress') {
          this.state.activeTurns.set(vibeString(this.state.session.id), vibeString(turn.id))
        }
      }
    } catch (error) {
      rejectTurn(error)
      this.state.pendingTurn = undefined
      this.state.pendingPromptId = undefined
    }
    return completion
  }
}
