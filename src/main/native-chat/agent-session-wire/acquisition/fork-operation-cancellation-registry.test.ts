import { describe, expect, it } from 'vitest'
import { isAgentSessionForkSourceAdmissionRefusal } from '#shared/agent-session/failures/agent-session-definitive-refusal'
import {
  ForkOperationCancellationRegistry,
  isForkOperationCancelledError
} from './fork-operation-cancellation-registry'

describe('ForkOperationCancellationRegistry', () => {
  it('aborts an in-flight fork operation and removes it when cancelled by its caller', () => {
    const registry = new ForkOperationCancellationRegistry()
    const handle = registry.register({
      operationId: 'fork-op-1',
      callerKey: 'desktop-owner'
    })

    expect(registry.has('fork-op-1')).toBe(true)
    expect(handle.signal.aborted).toBe(false)

    const cancelled = registry.cancel('fork-op-1', 'desktop-owner')
    expect(cancelled).toBe(true)
    expect(handle.signal.aborted).toBe(true)
    expect(isForkOperationCancelledError(handle.signal.reason)).toBe(true)
    expect(registry.has('fork-op-1')).toBe(false)

    expect(registry.cancel('fork-op-1', 'desktop-owner')).toBe(false)
    handle.unregister()
  })

  it('refuses cancellation from a different caller', () => {
    const registry = new ForkOperationCancellationRegistry()
    const handle = registry.register({
      operationId: 'fork-op-2',
      callerKey: 'desktop-owner'
    })

    expect(registry.cancel('fork-op-2', 'other-device')).toBe(false)
    expect(handle.signal.aborted).toBe(false)
    expect(registry.has('fork-op-2')).toBe(true)

    handle.unregister()
    expect(registry.has('fork-op-2')).toBe(false)
  })

  it('returns false cleanly for unknown or already finished operations', () => {
    const registry = new ForkOperationCancellationRegistry()
    expect(registry.cancel('never-existed', 'desktop-owner')).toBe(false)

    const handle = registry.register({
      operationId: 'fork-op-3',
      callerKey: 'desktop-owner'
    })
    handle.unregister()

    expect(registry.has('fork-op-3')).toBe(false)
    expect(registry.cancel('fork-op-3', 'desktop-owner')).toBe(false)
  })

  it('aborts immediately when cancelled before registration by the same caller only', () => {
    const registry = new ForkOperationCancellationRegistry()
    expect(registry.cancel('fork-op-early', 'desktop-owner')).toBe(false)

    const otherCaller = registry.register({
      operationId: 'fork-op-early',
      callerKey: 'other-caller'
    })
    expect(otherCaller.signal.aborted).toBe(false)
    otherCaller.unregister()

    const sameCaller = registry.register({
      operationId: 'fork-op-early',
      callerKey: 'desktop-owner'
    })
    expect(sameCaller.signal.aborted).toBe(true)
    expect(isForkOperationCancelledError(sameCaller.signal.reason)).toBe(true)
    expect(registry.has('fork-op-early')).toBe(false)
    sameCaller.unregister()
  })

  it('aborts every active operation on cancelAll', () => {
    const registry = new ForkOperationCancellationRegistry()
    const first = registry.register({ operationId: 'op-a', callerKey: 'caller-a' })
    const second = registry.register({ operationId: 'op-b', callerKey: 'caller-b' })

    registry.cancelAll()

    expect(first.signal.aborted).toBe(true)
    expect(second.signal.aborted).toBe(true)
    expect(registry.has('op-a')).toBe(false)
    expect(registry.has('op-b')).toBe(false)
  })

  it('classifies fork providerRejected and forkCancelled as pre-commit refusals to prevent auto-restart', () => {
    expect(
      isAgentSessionForkSourceAdmissionRefusal({
        code: 'agent_session_operation_invalid',
        details: { reason: 'providerRejected' }
      })
    ).toBe(true)
    expect(
      isAgentSessionForkSourceAdmissionRefusal({
        code: 'agent_session_operation_invalid',
        details: { reason: 'forkCancelled' }
      })
    ).toBe(true)
  })
})
