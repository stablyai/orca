import { expect, it } from 'vitest'
import { getAgentStatusSessionBoundaryHandlerSourceLines } from './agent-status-session-boundary-source'

it('clears the OMP agent card on an in-place session_clear', () => {
  const source = getAgentStatusSessionBoundaryHandlerSourceLines('omp').join('\n')
  expect(source).toContain("pi.on('session_clear', onOmpSessionChange)")
  expect(source).toContain("pi.on('session_switch', onOmpSessionChange)")
})
