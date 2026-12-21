import { expect, it } from 'vitest'
import {
  dropMcpAppModelContext,
  reconcileMcpAppContext,
  setMcpAppModelContext,
  inspectMcpAppModelContext,
  reserveMcpAppModelContext
} from './mcp-app-model-context'

it('preserves later context across a delayed send acknowledgement and a stale removal', () => {
  const session = 'delayed-context'
  const update = (text: string) =>
    setMcpAppModelContext(session, { itemId: 'row', server: 'server', tool: 'tool', text })
  update('A')
  const first = inspectMcpAppModelContext(session, 'row')
  if (!first || first === 'not-removed') {
    throw new Error('Missing context')
  }
  using send = reserveMcpAppModelContext(session)
  expect(send?.text).toContain('\nA\n')
  update('A')
  send?.delivered()
  expect(inspectMcpAppModelContext(session, 'row', first.id)).toBe('not-removed')
  expect(inspectMcpAppModelContext(session, 'row')).toMatchObject({ text: 'A', inFlight: false })
})

it('blocks removal from handoff until every writer declines or delivery consumes the entry', () => {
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
    using first = reserveMcpAppModelContext(session)
    {
      using second = reserveMcpAppModelContext(session)
      expect(second?.text).toBe(first?.text)
      expect(remove()).toBe('not-removed')
    }
    expect(remove()).toBe('not-removed')
  }
  expect(remove()).toBeNull()
  expect(reserveMcpAppModelContext(session)).toBeNull()
  update()
  {
    using unread = reserveMcpAppModelContext(session)
    unread?.delivered()
  }
  expect(inspectMcpAppModelContext(session, 'row')).toMatchObject({ text: 'A', inFlight: false })
  {
    using send = reserveMcpAppModelContext(session)
    expect(send?.text).toContain('\nA\n')
    send?.delivered()
  }
  expect(inspectMcpAppModelContext(session, 'row')).toBeNull()
})

it('hands off a live replacement only within the same uninterrupted view', () => {
  const session = 'live-replacement'
  const publish = (text: string) =>
    setMcpAppModelContext(session, { itemId: 'row', server: 's', tool: 't', text })
  publish('first')
  using send = reserveMcpAppModelContext(session)
  publish('second')
  expect(send?.text).toContain('\nsecond\n')
  expect(inspectMcpAppModelContext(session, 'row')).toMatchObject({ inFlight: true })
  publish('third')
  send?.delivered()
  expect(inspectMcpAppModelContext(session, 'row')).toMatchObject({
    text: 'third',
    inFlight: false
  })
  using revoked = reserveMcpAppModelContext(session)
  publish('')
  publish('unrelated')
  expect(revoked?.text).toBe('')
  revoked?.delivered()
  expect(inspectMcpAppModelContext(session, 'row')).toMatchObject({ text: 'unrelated' })
})

it('omits a cleared entry and a removed replacement at provider handoff', () => {
  const session = 'revoked'
  const update = (itemId: string, text: string) =>
    setMcpAppModelContext(session, { itemId, server: 's', tool: 't', text })
  update('a', 'private')
  update('b', 'cleared')
  update('c', 'keep')
  using send = reserveMcpAppModelContext(session)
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

it('keeps reserved context under capacity pressure until dispatch releases it', () => {
  const session = 'busy'
  const update = (itemId: string) =>
    setMcpAppModelContext(session, { itemId, server: 's', tool: 't', text: itemId })
  update('first')
  {
    using send = reserveMcpAppModelContext(session)
    for (let i = 1; i <= 8; i++) {
      update(String(i))
    }
    expect(send?.text).toContain('\nfirst\n')
    expect(inspectMcpAppModelContext(session, '1')).toBeNull()
    using full = reserveMcpAppModelContext(session)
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

it('keeps a reserved legacy capture through a row edit but drops it on replacement', () => {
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
  using send = reserveMcpAppModelContext(session)
  rewrite(2, 'a.json')
  expect(send?.text).toContain('\nkeep\n')
  expect(inspectMcpAppModelContext(session, 'row', undefined, '[1,2]')).toMatchObject({
    text: 'keep'
  })
  rewrite(3, 'b.json')
  expect(send?.text).toBe('')
})
