import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createDatabase,
  createRuntime,
  driveToLiveIdle,
  PANE_KEY,
  temporaryDirectories
} from '../../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import type { RpcRequest } from '../../core'
import { RpcDispatcher } from '../../dispatcher'
import { TERMINAL_SEND_METHODS } from '../../methods/terminal/terminal-send-method'
import { mapDispatcherError } from '../../responses/dispatcher-error-response'
import { markEffectFreeRefusal } from '../../responses/effect-free-refusal'
import {
  getOrchestrationMutationExecutor,
  type DurableMutationInvocation
} from './orchestration-mutation-executor'

async function livePrompt() {
  const db = createDatabase('orca-prompt-refusal-')
  const { runtime, write } = await createRuntime(db)
  await driveToLiveIdle(runtime)
  const terminal = runtime.getTerminalHandleForPaneKey(PANE_KEY)
  if (!terminal) {
    throw new Error('expected the live pane to have a handle')
  }
  const request = (orchestrationRequestId: string, text = 'hi', handle = terminal): RpcRequest => ({
    id: orchestrationRequestId,
    authToken: 'test-auth-token',
    method: 'terminal.send',
    orchestrationRequestId,
    params: {
      terminal: handle,
      text,
      enter: true,
      agentPrompt: true,
      client: { id: 'desktop-1', type: 'desktop' }
    }
  })
  return { db, runtime, write, terminal, request }
}

describe('terminal prompt refused before any write', () => {
  afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('says it applied nothing only when no byte could reach the terminal', async () => {
    const { db, runtime, write, request } = await livePrompt()
    const dispatcher = new RpcDispatcher({ runtime, methods: TERMINAL_SEND_METHODS })

    // Nothing was written, so the request ID has no receipt to replay.
    await expect(
      dispatcher.dispatch(request('prompt-request-stale', 'hi', 'term_missing'))
    ).resolves.toMatchObject({
      ok: false,
      error: { code: 'terminal_handle_stale', data: { effectsApplied: false } }
    })
    // The write fails after the send was cleared to write: the prompt may be in the terminal.
    write.mockClear()
    write.mockReturnValue(false)
    const mayHaveWritten = await dispatcher.dispatch(request('prompt-request-written'))
    expect(write).toHaveBeenCalled()
    expect(mayHaveWritten).toMatchObject({ ok: false, error: { code: 'terminal_not_writable' } })
    expect(mayHaveWritten).not.toHaveProperty('error.data.effectsApplied')
    // The same ID with other text is refused before anything is written.
    await expect(
      dispatcher.dispatch(request('prompt-request-written', 'other'))
    ).resolves.toMatchObject({
      ok: false,
      error: { code: 'request_mismatch', data: { effectsApplied: false } }
    })
    db.close()
  })

  it('gives a joined send the same answer as the send it joined', async () => {
    const { db, runtime, request } = await livePrompt()
    const executor = getOrchestrationMutationExecutor(runtime)
    const joinedAnswers = async (requestId: string, effectPossible: boolean) => {
      const req = request(requestId)
      let started: () => void = () => undefined
      const reachedInvoke = new Promise<void>((resolve) => (started = resolve))
      let fail: () => void = () => undefined
      const first = executor.run(req, req.params, (mutation?: DurableMutationInvocation) => {
        if (effectPossible) {
          mutation?.markEffectPossible()
        }
        started()
        return new Promise((_resolve, reject) => {
          fail = () => reject(new Error('terminal_not_writable'))
        })
      })
      await reachedInvoke
      const joined = executor.run(req, req.params, () => {
        throw new Error('a joined send must not run its own effect')
      })
      fail()
      const errors = await Promise.all([first, joined].map((call) => call.catch((e) => e)))
      return errors.map((error) => mapDispatcherError(req, { runtimeId: 'rt' }, error))
    }

    for (const answer of await joinedAnswers('prompt-request-refused', false)) {
      expect(answer).toMatchObject({
        ok: false,
        error: { code: 'terminal_not_writable', data: { effectsApplied: false } }
      })
    }
    for (const answer of await joinedAnswers('prompt-request-may-write', true)) {
      expect(answer).toMatchObject({ ok: false, error: { code: 'terminal_not_writable' } })
      expect(answer).not.toHaveProperty('error.data.effectsApplied')
    }
    db.close()
  })

  it('keeps a shared wake failure unmarked on routes that never proved no effect', () => {
    const wakeFailure = markEffectFreeRefusal(new Error('terminal_not_writable'))
    const send = (agentPrompt: boolean): RpcRequest => ({
      id: 'send',
      authToken: 'test-auth-token',
      method: 'terminal.send',
      params: {
        terminal: 'term_1',
        text: 'hi',
        enter: true,
        agentPrompt,
        client: { type: 'desktop' }
      }
    })
    expect(mapDispatcherError(send(true), { runtimeId: 'rt' }, wakeFailure)).toMatchObject({
      error: { data: { effectsApplied: false } }
    })
    expect(mapDispatcherError(send(false), { runtimeId: 'rt' }, wakeFailure)).not.toHaveProperty(
      'error.data.effectsApplied'
    )
  })
})
