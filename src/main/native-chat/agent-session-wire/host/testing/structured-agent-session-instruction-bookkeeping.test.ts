import { expect, it, vi } from 'vitest'
import { agentJournalItemKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestSendParams
} from './structured-agent-session-host-test-data.test-fixture'
import {
  accept,
  CALLER,
  dispatch,
  eventually,
  host,
  proveOpen,
  publishFirst,
  registerStartupAttemptHostTests,
  restartWith,
  store,
  submission,
  turnBaseline,
  turnPlan
} from './structured-agent-session-startup-attempt-host-test-support'

registerStartupAttemptHostTests()

it.each(['metadata', 'note'] as const)(
  'keeps the repaired task accepted after later %s persistence fails',
  async (failure) => {
    const seed = await accept('seed provider history')
    await proveOpen()
    await eventually(async () => expect((await submission(seed))?.dispatchState).toBe('accepted'))
    await restartWith(publishFirst, { botHome: true, supportsGoals: true })
    const failed = Promise.withResolvers<void>()
    if (failure === 'note') {
      turnPlan.mockResolvedValueOnce({
        text: 'A genuinely newer SOUL update.',
        given: () => {},
        note: { kind: 'status', presentation: 'bot-context', text: 'Updated soul applied' }
      })
    }
    dispatch.mockImplementationOnce(async () => {
      if (failure === 'metadata') {
        const update = store.updateRecord.bind(store)
        vi.spyOn(store, 'updateRecord').mockImplementation(async (id, command, check) => {
          if (command.kind === 'ran-options') {
            failed.resolve()
            throw new Error('metadata storage unavailable')
          }
          return update(id, command, check)
        })
      } else {
        const journal = host.collaboratorsForTests().sessions.get(SESSION)!.journal
        const append = journal.appendItem.bind(journal)
        vi.spyOn(journal, 'appendItem').mockImplementation(async (...args) => {
          if (args[1].kind === 'status' && args[1].presentation === 'bot-context') {
            failed.resolve()
            throw new Error('note storage unavailable')
          }
          return append(...args)
        })
      }
      return {
        state: 'accepted',
        providerIdentity: {
          provider: 'codex',
          threadId: 'thread-alpha',
          turnId: 'task',
          ordinal: 1
        },
        ranOptions: { model: 'gpt-6.1-sol', effort: 'xhigh' }
      }
    })
    const params = hostTestSendParams('one owner task')
    expect(await host.send(CALLER, { ...params, userSend: true })).toMatchObject({ ok: true })
    await proveOpen()
    await failed.promise
    await host.flushStreamedEvents(SESSION)
    expect(await submission(params.envelope.clientOperationId)).toMatchObject({
      dispatchState: 'accepted',
      providerItemId: 'codex:thread-alpha:task:1'
    })
    await vi.advanceTimersByTimeAsync(10_000)
    const final = await submission(params.envelope.clientOperationId)
    expect(final?.dispatchState).toBe('accepted')
    expect(final?.rejection).toBeUndefined()
  }
)

it.each(['accepted', 'admitted'] as const)(
  'keeps a %s task, its context note and later work when the instruction baseline save fails',
  async (state) => {
    const seed = await accept('seed provider history')
    await proveOpen()
    await eventually(async () => expect((await submission(seed))?.dispatchState).toBe('accepted'))
    await restartWith(publishFirst, { botHome: true, supportsGoals: true })
    const baseline = { soul: 'a'.repeat(64), memory: 'b'.repeat(64), skills: null }
    turnBaseline.mockReturnValue(baseline)
    const update = store.updateRecord.bind(store)
    let failing = true
    const saves: string[] = []
    vi.spyOn(store, 'updateRecord').mockImplementation(async (id, command, check) => {
      if (command.kind !== 'instruction-baseline') {
        return update(id, command, check)
      }
      if (failing) {
        saves.push('failed')
        throw new Error('baseline storage unavailable')
      }
      const saved = await update(id, command, check)
      saves.push('saved')
      return saved
    })
    const given = vi.fn()
    turnPlan.mockResolvedValueOnce({
      text: 'A genuinely newer SOUL update.',
      given,
      note: { kind: 'status', presentation: 'bot-context', text: 'Updated soul applied' }
    })
    dispatch.mockImplementationOnce(async () =>
      state === 'accepted'
        ? {
            state,
            providerIdentity: {
              provider: 'codex',
              threadId: 'thread-alpha',
              turnId: 'task',
              ordinal: 1
            },
            ranOptions: { model: 'gpt-6.1-sol', effort: 'xhigh' }
          }
        : { state, ranOptions: { model: 'gpt-6.1-sol', effort: 'xhigh' } }
    )
    const first = hostTestSendParams('one owner task')
    expect(await host.send(CALLER, { ...first, userSend: true })).toMatchObject({ ok: true })
    await proveOpen()
    await eventually(() => expect(saves).toEqual(['failed']))
    await host.flushStreamedEvents(SESSION)
    expect(given).toHaveBeenCalledOnce()
    const firstId = first.envelope.clientOperationId
    const sent = await submission(firstId)
    expect(sent?.dispatchState).toBe(state === 'accepted' ? 'accepted' : 'pending')
    expect(sent?.rejection).toBeUndefined()
    // The note still lands, and the durable baseline stays the older, conservative one.
    const page = await host.history({ sessionId: SESSION, direction: 'tail', limit: 50 })
    const noteId = agentJournalItemKey({
      provider: 'orca',
      clientMessageId: `turn-context:${firstId}`
    })
    const notes = page.ok ? page.page.items.filter(({ itemId }) => itemId === noteId) : []
    expect(notes).toHaveLength(1)
    expect(store.getRecord(SESSION)?.instructionPolicy?.baseline).toBeUndefined()

    // Queued work after it is held behind an admitted send, never refused.
    failing = false
    if (state === 'admitted') {
      const queued = hostTestSendParams('a second owner task')
      expect(await host.send(CALLER, { ...queued, userSend: true })).toMatchObject({ ok: true })
      await host.flushStreamedEvents(SESSION)
      expect((await submission(queued.envelope.clientOperationId))?.rejection).toBeUndefined()
      expect((await submission(firstId))?.dispatchState).toBe('pending')
      return
    }
    // Queued work after it still goes out, and a later accepted plan retries the save.
    turnPlan.mockResolvedValueOnce({ text: 'Another update.', given: () => {} })
    const second = hostTestSendParams('a second owner task')
    expect(await host.send(CALLER, { ...second, userSend: true })).toMatchObject({ ok: true })
    await eventually(async () =>
      expect((await submission(second.envelope.clientOperationId))?.dispatchState).toBe('accepted')
    )
    await eventually(() => expect(saves).toEqual(['failed', 'saved']))
    expect(store.getRecord(SESSION)?.instructionPolicy?.baseline).toEqual(baseline)

    // A reopen reads the saved baseline back.
    await restartWith(publishFirst, { botHome: true, supportsGoals: true })
    expect(store.getRecord(SESSION)?.instructionPolicy?.baseline).toEqual(baseline)
    expect((await submission(firstId))?.rejection).toBeUndefined()
  }
)

// Codex admits a send once turn/start answers: its input is in the thread, so the comparison
// advances then, before the provider's echo names the exact item.
it.each(['echo', 'reopen'] as const)(
  'keeps one note and no replay for an admitted send whose echo is withheld (%s)',
  async (next) => {
    const seed = await accept('seed provider history')
    await proveOpen()
    await eventually(async () => expect((await submission(seed))?.dispatchState).toBe('accepted'))
    await restartWith(publishFirst, { botHome: true, supportsGoals: true })
    const baseline = { soul: 'c'.repeat(64), memory: 'd'.repeat(64), skills: null }
    turnBaseline.mockReturnValue(baseline)
    turnPlan.mockResolvedValueOnce({
      text: 'A genuinely newer SOUL update.',
      given: () => {},
      note: { kind: 'status', presentation: 'bot-context', text: 'Updated soul applied' }
    })
    dispatch.mockImplementationOnce(async () => ({
      state: 'admitted',
      ranOptions: { model: 'gpt-6.1-sol', effort: 'xhigh' }
    }))
    const first = hostTestSendParams('one owner task')
    const firstId = first.envelope.clientOperationId
    expect(await host.send(CALLER, { ...first, userSend: true })).toMatchObject({ ok: true })
    await proveOpen()
    await eventually(() =>
      expect(store.getRecord(SESSION)?.instructionPolicy?.baseline).toEqual(baseline)
    )
    await host.flushStreamedEvents(SESSION)
    expect((await submission(firstId))?.dispatchState).toBe('pending')
    const noteId = agentJournalItemKey({
      provider: 'orca',
      clientMessageId: `turn-context:${firstId}`
    })
    const notes = async () => {
      const page = await host.history({ sessionId: SESSION, direction: 'tail', limit: 50 })
      return page.ok ? page.page.items.filter(({ itemId }) => itemId === noteId).length : -1
    }
    const sends = () =>
      dispatch.mock.calls.filter(([input]) => input.clientMessageId === firstId).length
    expect(await notes()).toBe(1)

    if (next === 'echo') {
      // The exact echo names the item; the send settles without a second note or send.
      await host.settleLateDispatch({
        sessionId: SESSION,
        clientMessageId: firstId,
        providerIdentity: {
          provider: 'codex',
          threadId: 'thread-alpha',
          turnId: 'task',
          ordinal: 1
        }
      })
      await eventually(async () =>
        expect((await submission(firstId))?.dispatchState).toBe('accepted')
      )
    } else {
      // A reopen before the echo: the send is not replayed and reads as unconfirmed; the saved
      // comparison stays advanced, so the note is not repeated.
      await restartWith(publishFirst, { botHome: true, supportsGoals: true })
      expect(store.getRecord(SESSION)?.instructionPolicy?.baseline).toEqual(baseline)
      const reopened = await submission(firstId)
      expect(reopened?.dispatchState).not.toBe('rejected')
      expect(reopened?.rejection).toBeUndefined()
    }
    expect(sends()).toBe(1)
    expect(await notes()).toBe(1)
  }
)
