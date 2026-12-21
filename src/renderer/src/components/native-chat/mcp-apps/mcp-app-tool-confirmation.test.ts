import { describe, expect, it } from 'vitest'
import { createMcpAppToolConfirmationGate } from './mcp-app-tool-confirmation'

describe('MCP App confirmation decisions', () => {
  it('shares a decline across overlapping retries and re-arms only for a new interaction', async () => {
    const decision = Promise.withResolvers<'declined'>()
    const prompts: unknown[] = []
    const beforeCancel = performance.timeOrigin + performance.now()
    const gate = createMcpAppToolConfirmationGate({
      ask: async (_tool, args) => {
        prompts.push(args.sequence)
        return decision.promise
      }
    })
    const first = gate.confirm('preview_poll', { sequence: 1 })
    const second = gate.confirm('preview_poll', { sequence: 2 })
    decision.resolve('declined')
    expect(await Promise.all([first, second])).toEqual([false, false])
    const afterCancel = performance.timeOrigin + performance.now()
    gate.noteUserInteraction(beforeCancel)
    expect(await gate.confirm('preview_poll', { sequence: 3 })).toBe(false)
    expect(prompts).toEqual([1])
    gate.noteUserInteraction(afterCancel + 1)
    expect(await gate.confirm('preview_poll', { sequence: 4 })).toBe(false)
    expect(prompts).toEqual([1, 4])
  })

  it('requires a separate decision for every approved call and its own arguments', async () => {
    const firstDecision = Promise.withResolvers<'approved'>()
    const seen: unknown[] = []
    const gate = createMcpAppToolConfirmationGate({
      ask: async (_tool, args) => {
        seen.push(args.sequence)
        return args.sequence === 1 ? firstDecision.promise : 'declined'
      }
    })
    const first = gate.confirm('tap', { sequence: 1 })
    const second = gate.confirm('tap', { sequence: 2 })
    expect(seen).toEqual([1])
    firstDecision.resolve('approved')
    expect(await Promise.all([first, second])).toEqual([true, false])
    expect(seen).toEqual([1, 2])
  })

  it('releases cancelled waiters without storing a refusal and isolates unrelated tools', async () => {
    const decision = Promise.withResolvers<'aborted'>()
    const active = new AbortController()
    const queued = new AbortController()
    const gate = createMcpAppToolConfirmationGate({
      ask: async (_tool, _args, signal) => {
        if (signal === active.signal) {
          return decision.promise
        }
        return 'approved'
      }
    })
    const first = gate.confirm('preview_poll', {}, active.signal)
    const second = gate.confirm('preview_poll', {}, queued.signal)
    queued.abort()
    expect(await second).toBe(false)
    expect(await gate.confirm('tap', {})).toBe(true)
    active.abort()
    decision.resolve('aborted')
    expect(await first).toBe(false)
    expect(await gate.confirm('preview_poll', {})).toBe(true)
  })
})
