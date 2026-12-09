import { vibeSessionHistory } from './vibe-history-pages'
import { forkVibeConversation } from './vibe-fork-boundary'
import { vibeObject, vibeString, type VibeRequest } from './vibe-wire-values'
import { randomUUID } from 'node:crypto'
import { vibePromptBlocks, vibePromptContent } from './vibe-session-options'
import {
  prepareVibeRewind,
  vibeHistoryDigest,
  resolveVibeTurnIndex,
  vibeSessionTurns
} from './vibe-native-checkpoints'
import type { VibeAppServerState } from './vibe-app-server-state'
export class VibeAppServerControls {
  constructor(
    private readonly state: VibeAppServerState,
    private readonly request: VibeRequest,
    private readonly initialize: () => Promise<unknown>
  ) {}
  async requestExtension(method: string, value: unknown, timeoutMs = 30_000): Promise<unknown> {
    const params = vibeObject(value)
    const request = (method: string, params: unknown) => this.request(method, params, { timeoutMs })
    if (method === 'session/rewind' || method === '_session/rewind') {
      throw new Error('Vibe rewind requires a prepared Orca checkpoint')
    }
    if (method === '_orca/rewind/prepare') {
      return prepareVibeRewind(
        request,
        vibeString(this.state.session.id),
        vibeString(params.beforeTurnId)
      )
    }
    if (method === '_orca/rewind') {
      if (params.restoreFiles === true) {
        return { ok: false, reason: 'checkpoint-unavailable' }
      }
      const prepared = await prepareVibeRewind(
        request,
        vibeString(this.state.session.id),
        vibeString(params.beforeTurnId)
      )
      if (!prepared.ok) {
        return prepared
      }
      if (params.historyDigest && params.historyDigest !== prepared.revert.historyDigest) {
        return { ok: false }
      }
      const reply = vibeObject(
        await request('session/rewind', {
          sessionId: this.state.session.id,
          entryId: prepared.entryId,
          inplace: true,
          restoreFiles: false
        })
      )
      const history = await vibeSessionHistory(request, prepared.revert.threadId)
      if (vibeHistoryDigest(history) !== prepared.revert.keptHistoryDigest) {
        throw new Error('Vibe did not confirm the requested rewind boundary')
      }
      this.state.adopt(vibeObject(reply.state))
      return { ok: true, restoreErrors: reply.restoreErrors, restoredPaths: reply.restoredPaths }
    }
    if (method === '_orca/rewind/recover') {
      const sessionId = vibeString(this.state.session.id)
      if (params.threadId && params.threadId !== sessionId) {
        return { ok: false }
      }
      if (
        typeof params.historyDigest === 'string' &&
        typeof params.keptHistoryDigest === 'string'
      ) {
        const digest = vibeHistoryDigest(await vibeSessionHistory(request, sessionId))
        return {
          ok: digest === params.keptHistoryDigest,
          unchanged: digest === params.historyDigest
        }
      }
      const turns = await vibeSessionTurns(request, sessionId)
      return {
        ok:
          (await resolveVibeTurnIndex(
            request,
            vibeString(this.state.session.id),
            turns,
            vibeString(params.beforeTurnId)
          )) < 0 && (turns.at(-1)?.id ?? null) === params.keptTurnId
      }
    }
    if (method === '_session/steering') {
      const expectedTurnId = this.state.activeTurns.get(vibeString(this.state.session.id))
      if (!expectedTurnId) {
        return { outcome: 'promptRequired' }
      }
      await this.request(
        'turn/steer',
        {
          sessionId: this.state.session.id,
          expectedTurnId,
          message: vibePromptContent(vibePromptBlocks(params.prompt)),
          clientUserMessageId: randomUUID(),
          idempotencyKey: randomUUID()
        },
        { timeoutMs }
      )
      return { outcome: 'injected' }
    }
    const reply = await this.request(method.replace(/^_/, ''), params, { timeoutMs })
    if (method.startsWith('_goal/')) {
      const goal = method === '_goal/clear' ? null : vibeObject(reply).goal
      if (goal !== undefined) {
        this.state.emitGoal(goal)
      }
    }
    return reply
  }

  async forkSession(sessionId: string, cwd: string, throughTurnId?: string): Promise<string> {
    return (await this.forkWithMapping(sessionId, cwd, throughTurnId)).sessionId
  }

  async forkWithMapping(
    sessionId: string,
    cwd: string,
    throughTurnId?: string,
    signal?: AbortSignal
  ) {
    signal?.throwIfAborted()
    await this.initialize()
    const request: VibeRequest = (method, params) => {
      if (method !== 'session/delete') {
        signal?.throwIfAborted()
      }
      return this.request(method, params, { timeoutMs: 30_000 })
    }
    return forkVibeConversation(request, sessionId, cwd, throughTurnId, signal)
  }

  async requestSessionFreeExtension(
    method: string,
    value: unknown,
    timeoutMs: number | null = 30_000
  ): Promise<unknown> {
    await this.initialize()
    if (method === 'session/rewind' || method === '_session/rewind') {
      throw new Error('Vibe rewind requires a prepared Orca checkpoint')
    }
    if (method !== 'orca/history') {
      return this.request(method, value, { timeoutMs })
    }
    const params = vibeObject(value)
    return vibeSessionHistory(
      (method, params) => this.request(method, params, { timeoutMs }),
      vibeString(params.sessionId)
    )
  }
}
