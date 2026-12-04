import { expect, it, vi } from 'vitest'
import { StructuredAgentSessionAcquireAborts } from './structured-agent-session-acquire-aborts'

it('keeps passive waits cancelable by Stop and quit without firing activity notifications', () => {
  const workChanged = vi.fn()
  const aborts = new StructuredAgentSessionAcquireAborts(workChanged)

  const passive = aborts.beginPassive('session-1')
  expect(aborts.has('session-1')).toBe(false)
  expect(workChanged).not.toHaveBeenCalled()

  const captured = aborts.captureOperations('session-1')
  expect(captured).toHaveLength(1)
  expect(aborts.abort('session-1', 'stopped')).toEqual({ reached: true, handedOver: false })
  expect(passive.signal.aborted).toBe(true)
  passive.end()
  expect(workChanged).not.toHaveBeenCalled()

  const active = aborts.begin('session-1')
  expect(aborts.has('session-1')).toBe(true)
  expect(workChanged).toHaveBeenCalledTimes(1)
  active.end()
  expect(aborts.has('session-1')).toBe(false)
  expect(workChanged).toHaveBeenCalledTimes(2)

  aborts.abortAll('quit')
  expect(aborts.beginPassive('session-2').signal.aborted).toBe(true)
})
