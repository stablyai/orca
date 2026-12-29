import { describe, expect, it, vi } from 'vitest'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/acp/antigravity-acp-launch-spec'
import { AcpStructuredOptions } from './acp-structured-options'
import {
  assertAcpOpenModelList,
  drainAcpResumeCursorWrite,
  syncAcpResumeCursor
} from './acp-resume-cursor-sync'
import { initializeAcpStructuredSession } from '../session/start/acp-structured-handshake'
import { AcpStructuredChildren } from '../session/children/acp-structured-child-lifecycle'
import { AcpStructuredSessionAdapter } from '../session/acp-structured-session-adapter'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import { AcpPromptTurns } from '../timeline/acp-prompt-turns'

const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

describe('mid-session ACP resumeCursor sync', () => {
  it('drains pending resumeCursorWrite on close and uses monotonic revisions so older failures cannot roll back newer selections', async () => {
    const options = new AcpStructuredOptions(ANTIGRAVITY_LAUNCH_SPEC.dialect)
    options.adoptSession(
      {
        models: {
          currentModelId: 'model-a',
          availableModels: [
            { modelId: 'model-a', name: 'A' },
            { modelId: 'model-b', name: 'B' },
            { modelId: 'model-c', name: 'C' }
          ]
        }
      },
      'new'
    )
    const gates: {
      cursor: string
      resolve: () => void
      reject: (error: Error) => void
    }[] = []
    const persisted: string[] = []
    const child: {
      sessionId: string
      fence: number
      acquisitionGeneration: string
      spec: typeof ANTIGRAVITY_LAUNCH_SPEC
      options: AcpStructuredOptions
      lane: {
        translator: { providerSessionId: string }
        openTurnId: string | null
        whenTurnLeaves: () => Promise<void>
        apply: () => void
        flush: () => void
        dispose: () => void
      }
      prompts: { clear: () => void }
      turns: {
        steerCancel: { clear: () => void }
        running: boolean
        whenIdle: () => Promise<void>
        end: () => void
        heldSends: Set<string>
      }
      connection: { close: () => Promise<boolean>; stderrTail: () => string }
      ended: boolean
      closeRequested: boolean
      failureClose: string | null
      journalClosed: string | null
      exitObservedAt: number | null
      dispose: () => void
      resumeCursor?: string
      persistedResumeCursor?: string
      resumeCursorWriteRevision?: number
      resumeCursorWrite?: Promise<void>
    } = {
      sessionId: 'chat-drain',
      fence: 1,
      acquisitionGeneration: 'gen-1',
      spec: ANTIGRAVITY_LAUNCH_SPEC,
      options,
      lane: {
        translator: { providerSessionId: 'native-drain' },
        openTurnId: null,
        whenTurnLeaves: async () => {},
        apply: () => {},
        flush: () => {},
        dispose: () => {}
      },
      prompts: { clear: () => {} },
      turns: {
        steerCancel: { clear: () => {} },
        running: false,
        whenIdle: async () => {},
        end: () => {},
        heldSends: new Set<string>()
      },
      connection: { close: async () => true, stderrTail: () => '' },
      ended: false,
      closeRequested: false,
      failureClose: null,
      journalClosed: null,
      exitObservedAt: null,
      dispose: () => {},
      resumeCursor: '{"v":1,"auth":"agy-login","model":"model-a"}',
      persistedResumeCursor: '{"v":1,"auth":"agy-login","model":"model-a"}',
      resumeCursorWriteRevision: 0,
      resumeCursorWrite: undefined
    }
    const deps = {
      spec: ANTIGRAVITY_LAUNCH_SPEC,
      stopGraceMs: 10,
      persistResumePoint: ({ handle }: { handle: { resumeCursor?: string } }) =>
        new Promise<void>((resolve, reject) => {
          gates.push({
            cursor: handle.resumeCursor ?? '',
            resolve: () => {
              if (handle.resumeCursor) {
                persisted.push(handle.resumeCursor)
              }
              resolve()
            },
            reject
          })
        })
    }

    // Switch B -> C -> B while the first B write is in flight, then reject the first B write.
    options.adoptModel('model-b')
    syncAcpResumeCursor(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only cursor sync fields are read.
      child as unknown as Parameters<typeof syncAcpResumeCursor>[0],
      deps
    )
    options.adoptModel('model-c')
    syncAcpResumeCursor(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only cursor sync fields are read.
      child as unknown as Parameters<typeof syncAcpResumeCursor>[0],
      deps
    )
    options.adoptModel('model-b')
    syncAcpResumeCursor(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only cursor sync fields are read.
      child as unknown as Parameters<typeof syncAcpResumeCursor>[0],
      deps
    )

    const children = new AcpStructuredChildren(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stopSession only reads these deps.
      deps as unknown as ConstructorParameters<typeof AcpStructuredChildren>[0]
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stopSession reads these child fields.
    children.sessions.set(child.sessionId, child as unknown as AcpStructuredSession)
    const closing = children.close(child.sessionId, true)

    await flush()
    expect(gates).toHaveLength(1)
    expect(gates[0]!.cursor).toContain('"model":"model-b"')
    // Reject the stale first B write: monotonic revision prevents rolling back the newer B selection to A.
    gates[0]!.reject(new Error('transient store error'))
    await flush()
    expect(child.resumeCursor).toBe('{"v":1,"auth":"agy-login","model":"model-b"}')

    expect(gates).toHaveLength(2)
    expect(gates[1]!.cursor).toContain('"model":"model-c"')
    gates[1]!.resolve()
    await flush()

    expect(gates).toHaveLength(3)
    expect(gates[2]!.cursor).toContain('"model":"model-b"')
    gates[2]!.resolve()

    await closing
    expect(persisted).toEqual([
      '{"v":1,"auth":"agy-login","model":"model-c"}',
      '{"v":1,"auth":"agy-login","model":"model-b"}'
    ])
    expect(child.resumeCursor).toBe('{"v":1,"auth":"agy-login","model":"model-b"}')
  })

  it('preserves newer model B across kept-agent reattachment instead of overwriting with stale startup A', async () => {
    const startupResponse = {
      sessionId: 'kept-session',
      models: {
        currentModelId: 'model-a',
        availableModels: [
          { modelId: 'model-a', name: 'A' },
          { modelId: 'model-b', name: 'B' }
        ]
      }
    }
    const runKeptReattach = async (opts: { persistedCursor: string; replayModelB: boolean }) => {
      const options = new AcpStructuredOptions(ANTIGRAVITY_LAUNCH_SPEC.dialect)
      const connection = {
        kept: {},
        exited: false,
        closed: false,
        stderrTail: () => '',
        initialize: async () => ({ protocolVersion: 1, authMethods: [] }),
        start: async (
          _params: unknown,
          onAccepted?: (accepted: {
            kind: 'loaded'
            sessionId: string
            response: typeof startupResponse
          }) => void
        ) => {
          const accepted = {
            kind: 'loaded' as const,
            sessionId: 'kept-session',
            response: startupResponse
          }
          onAccepted?.(accepted)
          if (opts.replayModelB) {
            options.adoptModel('model-b')
          }
          return accepted
        }
      }
      const lane = {
        dispose: () => {},
        apply: () => {},
        translator: {
          providerSessionId: 'kept-session',
          finishLoad: () => {},
          contextModels: () => []
        }
      }
      const launch = {
        spec: ANTIGRAVITY_LAUNCH_SPEC,
        cwd: '/tmp',
        env: {},
        resume: {
          sessionId: 'kept-session',
          key: 'k',
          cwd: '/tmp',
          cursor: opts.persistedCursor,
          lossKeys: []
        }
      }
      const opened = await initializeAcpStructuredSession(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only handshake-read members are exercised.
        {
          acquire: { identity: { sessionId: 'chat-kept' }, fence: 2, permissionMode: 'own' },
          signal: new AbortController().signal,
          deps: { now: () => 42 },
          generation: 'gen-2',
          launch,
          connection,
          options,
          prompts: { withdrawAll: () => {}, withdrawPrompt: () => {} },
          child: {
            sessionId: 'chat-kept',
            fence: 2,
            ended: false,
            closeRequested: false,
            journalClosed: null,
            connection,
            spec: ANTIGRAVITY_LAUNCH_SPEC,
            permissionModes: ANTIGRAVITY_LAUNCH_SPEC.permissionModeConfig?.values
          },
          abandoned: () => false,
          lanes: { create: () => lane, clear: () => {}, finishLoad: () => null },
          onSettled: () => {},
          onSessionLost: () => {}
        } as unknown as Parameters<typeof initializeAcpStructuredSession>[0]
      )
      return opened.link?.handle.resumeCursor
    }

    // Relay replays B over stale startup A and stale persisted A -> records B.
    expect(
      await runKeptReattach({
        persistedCursor: '{"v":1,"auth":"agy-login","model":"model-a"}',
        replayModelB: true
      })
    ).toBe('{"v":1,"auth":"agy-login","model":"model-b"}')

    // Persisted cursor already has B while startup response still has A -> preserves B.
    expect(
      await runKeptReattach({
        persistedCursor: '{"v":1,"auth":"agy-login","model":"model-b"}',
        replayModelB: false
      })
    ).toBe('{"v":1,"auth":"agy-login","model":"model-b"}')
  })

  it('aborts dispatch wait immediately while resumeCursorWrite is pending without cancelling the background write', async () => {
    const options = new AcpStructuredOptions(ANTIGRAVITY_LAUNCH_SPEC.dialect)
    options.adoptSession(
      {
        models: {
          currentModelId: 'gemini-4-neon',
          availableModels: [
            { modelId: 'gemini-4-neon', name: 'Gemini' },
            { modelId: 'claude-sonnet-4-6', name: 'Claude' }
          ]
        }
      },
      'new'
    )
    let resolvePersist!: () => void
    const persisted: string[] = []
    const deps = {
      spec: ANTIGRAVITY_LAUNCH_SPEC,
      stopGraceMs: 10,
      persistResumePoint: ({ handle }: { handle: { resumeCursor?: string } }) =>
        new Promise<void>((resolve) => {
          resolvePersist = () => {
            if (handle.resumeCursor) {
              persisted.push(handle.resumeCursor)
            }
            resolve()
          }
        })
    }
    const dispatched = vi.fn()
    const beforeDispatch = vi.fn()
    const session = {
      sessionId: 'chat-abort-drain',
      fence: 1,
      acquisitionGeneration: 'gen-1',
      spec: ANTIGRAVITY_LAUNCH_SPEC,
      cwd: '/tmp',
      permissionModes: undefined,
      permission: 'ask' as const,
      launchArgsGrantFullAccess: false,
      connection: {
        exited: false,
        initialize: async () => ({ protocolVersion: 1, authMethods: [] }),
        close: async () => true,
        stderrTail: () => ''
      },
      options,
      lane: {
        translator: { providerSessionId: 'native-abort' },
        openTurnId: null
      },
      prompts: { clear: () => {} },
      turns: {
        steerCancel: { is: () => false },
        running: false,
        steersMail: false,
        takesSteerNow: false,
        startsPromptNow: true,
        dispatch: dispatched
      },
      ended: false,
      closeRequested: false,
      failureClose: null,
      journalClosed: null,
      exitObservedAt: null,
      resumeCursor: '{"v":1,"auth":"agy-login","model":"gemini-4-neon"}',
      persistedResumeCursor: '{"v":1,"auth":"agy-login","model":"gemini-4-neon"}',
      resumeCursorWriteRevision: 0,
      resumeCursorWrite: undefined as Promise<void> | undefined,
      dispose: () => {}
    }

    // Start a pending cursor write that will not settle until resolvePersist() is called.
    options.adoptModel('claude-sonnet-4-6')
    syncAcpResumeCursor(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only cursor sync fields are read.
      session as unknown as Parameters<typeof syncAcpResumeCursor>[0],
      deps
    )
    expect(session.resumeCursorWrite).toBeDefined()

    // Already-aborted signal unblocks drainAcpResumeCursorWrite immediately.
    const alreadyAborted = new AbortController()
    alreadyAborted.abort(new Error('already aborted'))
    await expect(drainAcpResumeCursorWrite(session, alreadyAborted.signal)).rejects.toThrow(
      'already aborted'
    )

    // Aborting dispatch while resumeCursorWrite is pending unblocks dispatch immediately.
    const adapter = new AcpStructuredSessionAdapter(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatch only reads these deps.
      deps as unknown as ConstructorParameters<typeof AcpStructuredSessionAdapter>[0]
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test injects ready session into adapter.
    ;(adapter as unknown as { children: AcpStructuredChildren }).children.sessions.set(
      session.sessionId,
      session as unknown as AcpStructuredSession
    )

    const controller = new AbortController()
    const removeSpy = vi.spyOn(controller.signal, 'removeEventListener')
    const dispatchPromise = adapter.dispatch({
      sessionId: session.sessionId,
      fence: 1,
      clientMessageId: 'msg-1',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hello' }] },
      signal: controller.signal,
      beforeDispatch
    })

    await flush()
    controller.abort(new Error('user stopped'))
    await expect(dispatchPromise).rejects.toThrow('user stopped')
    expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function))
    expect(beforeDispatch).not.toHaveBeenCalled()
    expect(dispatched).not.toHaveBeenCalled()

    // The underlying cursor write still runs to completion in the background.
    expect(session.resumeCursorWrite).toBeDefined()
    resolvePersist()
    await drainAcpResumeCursorWrite(session)
    expect(persisted).toEqual(['{"v":1,"auth":"agy-login","model":"claude-sonnet-4-6"}'])
    expect(session.resumeCursorWrite).toBeUndefined()
  })

  it('carries the confirmed live execution model on dispatch even when resumeCursor persistence fails', async () => {
    const options = new AcpStructuredOptions(ANTIGRAVITY_LAUNCH_SPEC.dialect)
    options.adoptSession(
      {
        models: {
          currentModelId: 'gemini-4-neon',
          availableModels: [
            { modelId: 'gemini-4-neon', name: 'Gemini' },
            { modelId: 'claude-sonnet-4-6', name: 'Claude' }
          ]
        }
      },
      'new'
    )
    const deps = {
      spec: ANTIGRAVITY_LAUNCH_SPEC,
      stopGraceMs: 10,
      persistResumePoint: async () => {
        throw new Error('disk full')
      }
    }
    const dispatched = vi.fn()
    const session = {
      sessionId: 'chat-failed-cursor',
      fence: 1,
      acquisitionGeneration: 'gen-1',
      spec: ANTIGRAVITY_LAUNCH_SPEC,
      cwd: '/tmp',
      permissionModes: undefined,
      permission: 'ask' as const,
      launchArgsGrantFullAccess: false,
      connection: {
        exited: false,
        initialize: async () => ({ protocolVersion: 1, authMethods: [] }),
        close: async () => true,
        stderrTail: () => ''
      },
      options,
      lane: {
        translator: { providerSessionId: 'native-failed-cursor' },
        agentTurn: { retireLostSession: () => {} },
        openTurnId: null
      },
      prompts: { clear: () => {} },
      turns: {
        steerCancel: { is: () => false },
        running: false,
        steersMail: false,
        takesSteerNow: false,
        startsPromptNow: true,
        dispatch: dispatched
      },
      ended: false,
      closeRequested: false,
      failureClose: null,
      journalClosed: null,
      exitObservedAt: null,
      resumeCursor: '{"v":1,"auth":"agy-login","model":"gemini-4-neon"}',
      persistedResumeCursor: '{"v":1,"auth":"agy-login","model":"gemini-4-neon"}',
      resumeCursorWriteRevision: 0,
      resumeCursorWrite: undefined as Promise<void> | undefined,
      dispose: () => {}
    }

    // Switch live model from Gemini to Claude; cursor persistence fails and rolls back resumeCursor to Gemini.
    options.adoptModel('claude-sonnet-4-6')
    syncAcpResumeCursor(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only cursor sync fields are read.
      session as unknown as Parameters<typeof syncAcpResumeCursor>[0],
      deps
    )
    await drainAcpResumeCursorWrite(session)
    expect(session.resumeCursor).toBe('{"v":1,"auth":"agy-login","model":"gemini-4-neon"}')

    const adapter = new AcpStructuredSessionAdapter(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatch only reads these deps.
      deps as unknown as ConstructorParameters<typeof AcpStructuredSessionAdapter>[0]
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test injects ready session into adapter.
    ;(adapter as unknown as { children: AcpStructuredChildren }).children.sessions.set(
      session.sessionId,
      session as unknown as AcpStructuredSession
    )

    const outcome = await adapter.dispatch({
      sessionId: session.sessionId,
      fence: 1,
      clientMessageId: 'msg-claude',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'run claude' }] }
    })
    expect(outcome).toEqual({ state: 'admitted' })
    expect(dispatched).toHaveBeenCalledWith(
      expect.objectContaining({
        clientMessageId: 'msg-claude',
        launchModel: 'claude-sonnet-4-6'
      }),
      expect.any(String)
    )

    // Opening the prompt turn forwards launchModel onto turn.open.
    const prompts = new AcpPromptTurns('native-failed-cursor', ANTIGRAVITY_LAUNCH_SPEC.dialect)
    const opened = prompts.open('msg-claude', 123, undefined, false, 'claude-sonnet-4-6')
    expect(opened.events[0]).toEqual({
      type: 'turn.open',
      turn: 'prompt:msg-claude',
      at: 123,
      launchModel: 'claude-sonnet-4-6'
    })
  })
})

describe('assertAcpOpenModelList', () => {
  it.each([
    ['a worker chat', 'antigravity', 'chat-1', true, 'safe', 'acp-empty-model-list'],
    ['a one-to-one chat', 'antigravity', 'chat-1', false, 'never', undefined],
    [
      'a group member',
      'antigravity',
      'bot-group-member-r-b',
      false,
      'safe',
      'acp-empty-model-list'
    ],
    ['another agent', 'grok', 'chat-1', true, 'never', undefined]
  ] as const)(
    'replays an empty model list only when nobody can resend: %s (#82065)',
    (_chat, agent, sessionId, dispatched, retry, replayOnce) => {
      const { dialect } = ANTIGRAVITY_LAUNCH_SPEC
      expect(() =>
        assertAcpOpenModelList({ agent, dialect }, false, new AcpStructuredOptions(dialect), {
          sessionId,
          hasActiveWorkerDispatch: () => dispatched
        })
      ).toThrow(expect.objectContaining({ retry, replayOnce }))
    }
  )
})
