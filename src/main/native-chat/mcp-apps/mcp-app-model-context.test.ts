import { expect, it } from 'vitest'
import {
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
  const next = inspectMcpAppModelContext(session, 'row')
  if (!next || next === 'not-removed') {
    throw new Error('Missing context')
  }
  using send = reserveMcpAppModelContext(session)
  send?.delivered()
  expect(inspectMcpAppModelContext(session, 'row', next.id)).toBe('not-removed')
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
  expect(inspectMcpAppModelContext(session, 'item', first.id, 'first')).toBeNull()
})
