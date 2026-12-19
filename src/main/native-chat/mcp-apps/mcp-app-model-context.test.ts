import { expect, it } from 'vitest'
import {
  dropMcpAppModelContext,
  replaceMcpAppEpoch,
  reconcileMcpAppContext,
  setMcpAppModelContext,
  inspectMcpAppModelContext,
  reserveMcpAppModelContext
} from './mcp-app-model-context'

it('preserves later context across a delayed send acknowledgement and a stale removal', async () => {
  const session = 'delayed-context'
  const update = (text: string) =>
    setMcpAppModelContext(session, { itemId: 'row', server: 'server', tool: 'tool', text })
  update('A')
  const first = inspectMcpAppModelContext(session, 'row')
  if (!first || first === 'not-removed') {
    throw new Error('Missing context')
  }
  using send = await reserveMcpAppModelContext(session, async () => true)
  expect(send?.text).toContain('\nA\n')
  update('A')
  send?.delivered()
  expect(inspectMcpAppModelContext(session, 'row', first.id)).toBe('not-removed')
  expect(inspectMcpAppModelContext(session, 'row')).toMatchObject({ text: 'A', inFlight: false })
})

it('allows only one writer and prevents removal until release or delivery', async () => {
  const session = 'dispatch-race'
  const update = () =>
    setMcpAppModelContext(session, { itemId: 'row', server: 'server', tool: 'tool', text: 'A' })
  update()
  const entry = inspectMcpAppModelContext(session, 'row')
  if (!entry || entry === 'not-removed') {
    throw new Error('Missing context')
  }
  const remove = () => inspectMcpAppModelContext(session, 'row', entry.id)
  {
    using first = await reserveMcpAppModelContext(session, async () => true)
    expect(first?.text).toContain('\nA\n')
    await expect(reserveMcpAppModelContext(session, async () => true)).rejects.toMatchObject({
      outcome: { state: 'rejected' }
    })
    expect(remove()).toBe('not-removed')
  }
  expect(remove()).toBeNull()
  expect(await reserveMcpAppModelContext(session, async () => true)).toBeNull()
  update()
  {
    using unread = await reserveMcpAppModelContext(session, async () => true)
    unread?.delivered()
  }
  expect(inspectMcpAppModelContext(session, 'row')).toMatchObject({ text: 'A', inFlight: false })
  {
    using send = await reserveMcpAppModelContext(session, async () => true)
    expect(send?.text).toContain('\nA\n')
    send?.delivered()
  }
  expect(inspectMcpAppModelContext(session, 'row')).toBeNull()
})

it('hands off a live replacement only within the same uninterrupted view', async () => {
  const session = 'live-replacement'
  const publish = (text: string) =>
    setMcpAppModelContext(session, { itemId: 'row', server: 's', tool: 't', text })
  publish('first')
  using send = await reserveMcpAppModelContext(session, async () => true)
  publish('second')
  await expect(reserveMcpAppModelContext(session, async () => true)).rejects.toMatchObject({
    outcome: { state: 'rejected' }
  })
  expect(send?.text).toContain('\nsecond\n')
  expect(inspectMcpAppModelContext(session, 'row')).toMatchObject({ inFlight: true })
  publish('third')
  send?.delivered()
  expect(inspectMcpAppModelContext(session, 'row')).toMatchObject({
    text: 'third',
    inFlight: false
  })
  using revoked = await reserveMcpAppModelContext(session, async () => true)
  publish('')
  publish('unrelated')
  revoked?.checkAdmission()
  expect(revoked?.text).toBe('')
  revoked?.delivered()
  expect(inspectMcpAppModelContext(session, 'row')).toMatchObject({ text: 'unrelated' })
})

it('isolates updates from a later view that reuses the same tool row', () => {
  const session = 'reused-row'
  const row = { itemId: 'item', server: 's', tool: 't' }
  setMcpAppModelContext(session, { ...row, viewId: 'first', text: 'private' })
  const first = inspectMcpAppModelContext(session, 'item', undefined, 'first')
  if (!first || first === 'not-removed') {
    throw new Error('Missing context')
  }
  expect(inspectMcpAppModelContext(session, 'item', undefined, 'next')).toBeNull()
  expect(inspectMcpAppModelContext(session, 'item', first.id, 'next')).toBe('not-removed')
  setMcpAppModelContext(session, { ...row, viewId: 'next', text: '' })
  expect(inspectMcpAppModelContext(session, 'item', undefined, 'first')).toBeNull()
})

it('discards replaced views and refuses stale context after a concurrent removal', async () => {
  const session = 'replaced'
  const row = { itemId: 'item', server: 's', tool: 't' }
  setMcpAppModelContext(session, { ...row, viewId: 'old', text: 'private' })
  setMcpAppModelContext(session, { ...row, itemId: 'other', viewId: 'new', text: 'current' })
  using send = await reserveMcpAppModelContext(
    session,
    async (_, id, view) => id === 'other' && view === 'new'
  )
  expect(send?.text).toContain('current')
  expect(send?.text).not.toContain('private')
  expect(inspectMcpAppModelContext(session, 'item', undefined, 'old')).toBeNull()
  send?.delivered()
  setMcpAppModelContext(session, { ...row, viewId: 'new', text: 'removed' })
  const pending = reserveMcpAppModelContext(session, async () => true)
  setMcpAppModelContext(session, { ...row, viewId: 'new', text: '' })
  expect(await pending).toBeNull()
})

it('never sends a superseded view while another row is being checked', async () => {
  const session = 'overlap'
  const row = { itemId: 'a', server: 'server', tool: 'tool', viewId: 'old', text: 'private' }
  setMcpAppModelContext(session, row)
  setMcpAppModelContext(session, { ...row, itemId: 'b', text: 'valid' })
  const delayed = Promise.withResolvers<boolean>()
  const pending = reserveMcpAppModelContext(
    session,
    async (_, item) => item === 'a' || delayed.promise
  )
  await Promise.resolve()
  setMcpAppModelContext(session, { ...row, viewId: 'next', text: '' })
  delayed.resolve(true)
  using send = await pending
  expect(send?.text).toContain('valid')
  expect(send?.text).not.toContain('private')
})

it('checks committed views at handoff even after reservation and without a successor update', async () => {
  const session = 'admission'
  const row = { itemId: 'a', server: 's', tool: 't', viewId: 'old', text: 'private' }
  setMcpAppModelContext(session, row)
  setMcpAppModelContext(session, { ...row, itemId: 'b', text: 'valid' })
  using send = await reserveMcpAppModelContext(session, async () => true)
  const replace = (itemId: string, viewId: string) =>
    reconcileMcpAppContext(
      session,
      [{ itemId, deleted: false }],
      [
        {
          itemId,
          sequence: 1,
          revision: 2,
          observedAt: 1,
          body: {
            kind: 'tool-call',
            name: 'tool',
            input: {},
            state: 'completed',
            mcpAppView: {
              viewId,
              server: 's',
              tool: 't',
              resourceUri: 'ui://app',
              documentPath: 'doc',
              snapshotPath: 'json'
            }
          }
        }
      ]
    )
  replace('a', 'new')
  replace('b', 'old')
  expect(send?.text).toContain('valid')
  expect(send?.text).not.toContain('private')
  setMcpAppModelContext(session, { ...row, itemId: 'b', text: 'later' })
  expect(send?.text).toContain('\nlater\n')
  setMcpAppModelContext(session, { ...row, itemId: 'b', text: 'unsent' })
  send?.delivered()
  expect(inspectMcpAppModelContext(session, 'b', undefined, 'old')).toMatchObject({
    text: 'unsent'
  })
})

it('holds pending context until overlapping epoch replacements commit or roll back', async () => {
  const session = 'epoch'
  const reserve = () => reserveMcpAppModelContext(session, async () => true)
  setMcpAppModelContext(session, { itemId: 'a', server: 's', tool: 't', text: 'keep' })
  const first = Promise.withResolvers<{ inputChanged: boolean }>()
  const second = Promise.withResolvers<{ inputChanged: boolean }>()
  {
    using send = await reserve()
    replaceMcpAppEpoch(session, first.promise)
    replaceMcpAppEpoch(session, second.promise)
    first.reject(new Error('busy'))
    await Promise.resolve()
    expect(() => send?.checkAdmission()).toThrow()
  }
  await expect(reserve()).rejects.toMatchObject({ outcome: { state: 'rejected' } })
  second.reject(new Error('closed'))
  await Promise.resolve()
  using recovered = await reserve()
  recovered?.checkAdmission()
  replaceMcpAppEpoch(session, Promise.resolve({ inputChanged: false }))
  expect(recovered?.text).toContain('keep')
  await Promise.resolve()
  expect(recovered?.text).toContain('keep')
  replaceMcpAppEpoch(session, Promise.resolve({ inputChanged: true }))
  await Promise.resolve()
  expect(() => recovered?.checkAdmission()).toThrow()
  expect(recovered?.text).toBe('')
  expect(await reserve()).toBeNull()
})

it('omits a cleared entry and a removed replacement at provider handoff', async () => {
  const session = 'revoked'
  const update = (itemId: string, text: string) =>
    setMcpAppModelContext(session, { itemId, server: 's', tool: 't', text })
  update('a', 'private')
  update('b', 'cleared')
  update('c', 'keep')
  using send = await reserveMcpAppModelContext(session, async () => true)
  update('a', 'replacement')
  update('b', '')
  const next = inspectMcpAppModelContext(session, 'a')
  if (!next || next === 'not-removed') {
    throw new Error('Missing replacement')
  }
  expect(inspectMcpAppModelContext(session, 'a', next.id)).toBeNull()
  expect(send?.text).toBe(
    '<mcp-app-context id="c">\nThe s app (t) in this chat reports:\nkeep\n</mcp-app-context>'
  )
  send?.delivered()
})

it('keeps reserved context under capacity pressure until dispatch releases it', async () => {
  const session = 'busy'
  const update = (itemId: string) =>
    setMcpAppModelContext(session, { itemId, server: 's', tool: 't', text: itemId })
  update('first')
  {
    const pending = reserveMcpAppModelContext(session, async () => true)
    for (let i = 1; i <= 8; i++) {
      update(String(i))
    }
    using send = await pending
    expect(send?.text).toContain('\nfirst\n')
    expect(inspectMcpAppModelContext(session, '1')).toBeNull()
  }
  {
    const validating = reserveMcpAppModelContext(session, async () => true)
    update('8')
    expect(() => update('overflow')).toThrow(/full/)
    using full = await validating
    setMcpAppModelContext(session, { itemId: '8', server: 's', tool: 't', text: 'updated' })
    expect(() => update('overflow')).toThrow(/full/)
    expect(full?.text).toContain('\nfirst\n')
    expect(full?.text).toContain('\nupdated\n')
  }
  update('retry')
  expect(inspectMcpAppModelContext(session, 'first')).toBeNull()
  expect(inspectMcpAppModelContext(session, 'retry')).toMatchObject({ text: 'retry' })
  dropMcpAppModelContext(session)
})

it('rejects a partial handoff and retries only the still-owned context once', async () => {
  const session = 'partial-context'
  for (const itemId of ['valid', 'unreadable', 'stale']) {
    setMcpAppModelContext(session, { itemId, server: 's', tool: 't', text: itemId })
  }
  await expect(
    reserveMcpAppModelContext(session, async (_, id) => {
      if (id === 'unreadable') {
        throw new Error('Journal unavailable')
      }
      return id === 'valid'
    })
  ).rejects.toMatchObject({
    outcome: { state: 'rejected', rejection: { kind: 'hostFault', neverReachedAgent: true } }
  })
  using retry = await reserveMcpAppModelContext(session, async () => true)
  expect(retry?.text).toContain('\nvalid\n')
  expect(retry?.text).toContain('\nunreadable\n')
  expect(retry?.text).not.toContain('\nstale\n')
  retry?.delivered()
  expect(await reserveMcpAppModelContext(session, async () => true)).toBeNull()
})

it('keeps a reserved legacy capture through a row edit but drops it on replacement', async () => {
  const session = 'edited-legacy-row'
  const capture = {
    sequence: 1,
    server: 'server',
    tool: 'tool',
    resourceUri: 'ui://app',
    snapshotPath: 'a.json',
    documentPath: 'doc.html'
  }
  const rewrite = (revision: number, snapshotPath: string) =>
    reconcileMcpAppContext(
      session,
      [{ itemId: 'row', deleted: false }],
      [
        {
          itemId: 'row',
          sequence: 1,
          observedAt: 100,
          revision,
          body: {
            kind: 'tool-call',
            name: 'tool',
            state: 'completed',
            input: {},
            mcpApp: { ...capture, snapshotPath }
          }
        }
      ]
    )
  setMcpAppModelContext(session, {
    itemId: 'row',
    legacyRow: '[1,1]',
    capture,
    server: 'server',
    tool: 'tool',
    text: 'keep'
  })
  {
    using send = await reserveMcpAppModelContext(session, async () => true)
    rewrite(2, 'a.json')
    expect(send?.text).toContain('\nkeep\n')
    expect(inspectMcpAppModelContext(session, 'row', undefined, undefined, '[1,2]')).toMatchObject({
      text: 'keep'
    })
  }
  let revision = 2
  await expect(
    reserveMcpAppModelContext(session, async () => {
      rewrite(++revision, 'a.json')
      return false
    })
  ).rejects.toMatchObject({ outcome: { state: 'rejected' } })
  using retry = await reserveMcpAppModelContext(
    session,
    async (_, __, ___, generation) => generation === '[1,4]'
  )
  expect(retry?.text).toContain('\nkeep\n')
  rewrite(5, 'b.json')
  expect(retry?.text).toBe('')
})
