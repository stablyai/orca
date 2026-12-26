import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import { vibeSessionHistory } from '../native-chat/transcript-history/mistral-vibe/vibe-history-pages'
import { forkVibeConversation } from './vibe-fork-boundary'
import {
  vibeObject,
  vibeString,
  type VibeRequest
} from '../native-chat/transcript-history/mistral-vibe/vibe-wire-values'
import { randomUUID } from 'node:crypto'
import { vibePromptBlocks, vibePromptContent } from './vibe-session-options'
import { prepareVibeRewind, compareVibeRewindHistory } from './vibe-native-checkpoints'
import type { VibeAppServerState } from './vibe-app-server-state'

function isHistoryDigest(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}

export class VibeAppServerControls {
  constructor(
    private readonly state: VibeAppServerState,
    private readonly request: VibeRequest,
    private readonly initialize: () => Promise<unknown>,
    private readonly requestFork: (
      params: unknown,
      original: string,
      signal: AbortSignal
    ) => Promise<unknown>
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
      if (params.historyDigest !== prepared.revert.historyDigest) {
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
      if (
        !compareVibeRewindHistory(
          history,
          prepared.revert.historyDigest,
          prepared.revert.keptHistoryDigest
        ).ok
      ) {
        throw new Error('Vibe did not confirm the requested rewind boundary')
      }
      const state = vibeObject(reply.state)
      this.state.seedUsage(vibeObject(state.session), 'rewind')
      this.state.adopt(state)
      return { ok: true, restoreErrors: reply.restoreErrors, restoredPaths: reply.restoredPaths }
    }
    if (method === '_orca/rewind/recover') {
      const sessionId = vibeString(this.state.session.id)
      if (
        params.threadId !== sessionId ||
        !isHistoryDigest(params.historyDigest) ||
        !isHistoryDigest(params.keptHistoryDigest)
      ) {
        return { ok: false, unchanged: false }
      }
      const result = compareVibeRewindHistory(
        await vibeSessionHistory(request, sessionId),
        params.historyDigest,
        params.keptHistoryDigest
      )
      if (result.ok) {
        const reply = vibeObject(
          await request('session/read', { sessionId, history: null, turns: null })
        )
        const session = vibeObject(vibeObject(reply.state).session)
        if (session.id !== sessionId) {
          throw new Error('Vibe returned another session')
        }
        this.state.seedUsage(session, 'rewind')
      }
      return result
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
      if (method === 'session/delete') {
        return this.request(method, params, { timeoutMs: 30_000 })
      }
      signal?.throwIfAborted()
      if (method === 'session/fork' && signal) {
        return this.requestFork(params, sessionId, signal)
      }
      return waitForPromiseWithSignal(this.request(method, params, { timeoutMs: 30_000 }), signal)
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
