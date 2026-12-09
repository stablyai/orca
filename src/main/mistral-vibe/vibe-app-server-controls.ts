import {
  vibeObject,
  vibeObjects,
  vibeString,
  type VibeRequest,
  type VibeObject
} from './vibe-wire-values'
import { AcpAgentError } from '../acp/transport/acp-errors'
import { randomUUID } from 'node:crypto'
import { vibePromptBlocks, vibePromptContent } from './vibe-session-options'
import {
  prepareVibeRewind,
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
    if (method === '_orca/rewind/prepare') {
      return prepareVibeRewind(
        request,
        vibeString(this.state.session.id),
        vibeString(params.beforeTurnId)
      )
    }
    if (method === '_orca/rewind/files') {
      const prepared = await prepareVibeRewind(
        request,
        vibeString(this.state.session.id),
        vibeString(params.beforeTurnId)
      )
      return prepared.ok
        ? request('session/rewind/read', {
            sessionId: this.state.session.id,
            entryId: prepared.entryId
          })
        : { hasFileChanges: false }
    }
    if (method === '_orca/rewind') {
      const prepared = await prepareVibeRewind(
        request,
        vibeString(this.state.session.id),
        vibeString(params.beforeTurnId)
      )
      if (!prepared.ok) {
        return prepared
      }
      const reply = vibeObject(
        await request('session/rewind', {
          sessionId: this.state.session.id,
          entryId: prepared.entryId,
          inplace: true,
          restoreFiles: params.restoreFiles === true
        })
      )
      this.state.adopt(vibeObject(reply.state))
      return { ok: true, restoreErrors: reply.restoreErrors, restoredPaths: reply.restoredPaths }
    }
    if (method === '_orca/rewind/recover') {
      const turns = await vibeSessionTurns(request, vibeString(this.state.session.id))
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
    await this.initialize()
    let afterTurnId: string | undefined
    if (throughTurnId) {
      const turns = await vibeSessionTurns(
        (method, params) => this.request(method, params),
        sessionId
      )
      const index = await resolveVibeTurnIndex(
        (method, params) => this.request(method, params),
        sessionId,
        turns,
        throughTurnId
      )
      if (index < 0 || turns[index].status === 'in_progress') {
        throw new AcpAgentError(-32602, 'The Vibe fork checkpoint is unavailable')
      }
      afterTurnId = vibeString(turns[index].id)
    }
    const reply = vibeObject(
      await this.request('session/fork', {
        sourceSessionId: sessionId,
        attach: false,
        ...(afterTurnId ? { afterTurnId } : {}),
        agentConfig: { cwd }
      })
    )
    return vibeString(vibeObject(vibeObject(reply.state).session).id)
  }

  async requestSessionFreeExtension(
    method: string,
    value: unknown,
    timeoutMs: number | null = 30_000
  ): Promise<unknown> {
    await this.initialize()
    if (method !== 'orca/history') {
      return this.request(method, value, { timeoutMs })
    }
    const params = vibeObject(value)
    const entries: VibeObject[] = []
    const cursors = new Set<string>()
    let cursor: string | undefined
    do {
      const page = vibeObject(
        await this.request(
          'session/history/list',
          {
            sessionId: params.sessionId,
            page: { direction: 'forward', limit: 500, ...(cursor ? { cursor } : {}) }
          },
          { timeoutMs }
        )
      )
      entries.push(...vibeObjects(page.items))
      cursor = typeof page.nextCursor === 'string' ? page.nextCursor : undefined
      if (cursor && cursors.has(cursor)) {
        throw new Error('Vibe repeated a history cursor')
      }
      if (cursor) {
        cursors.add(cursor)
      }
    } while (cursor)
    return entries
  }
}
