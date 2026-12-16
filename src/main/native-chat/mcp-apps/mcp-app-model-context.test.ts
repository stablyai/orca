import { expect, it } from 'vitest'
import {
  setMcpAppModelContext,
  inspectMcpAppModelContext,
  peekMcpAppModelContext
} from './mcp-app-model-context'

it('preserves later context across a delayed send acknowledgement and a stale removal', () => {
  const session = 'delayed-context'
  const update = (text: string) =>
    setMcpAppModelContext(session, { itemId: 'row', server: 'server', tool: 'tool', text })
  update('A')
  const send = peekMcpAppModelContext(session)
  expect(send?.text).toContain('\nA\n')
  update('A')
  send?.delivered()
  expect(inspectMcpAppModelContext(session, 'row')).toBe('A')
  update('B')
  expect(inspectMcpAppModelContext(session, 'row', 'A')).toBe('B')
  expect(inspectMcpAppModelContext(session, 'row', 'B')).toBeNull()
  expect(peekMcpAppModelContext(session)).toBeNull()
})
