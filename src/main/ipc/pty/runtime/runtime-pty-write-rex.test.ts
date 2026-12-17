import { beforeEach, describe, expect, it, vi } from 'vitest'
import { WRITE_ACCEPTED } from '../../../../shared/terminal/pty/lifecycle/pty-write-settlement'
import { writePtyFromRuntimeController } from './runtime-pty-write'

const { provider } = vi.hoisted(() => ({
  provider: {
    ownsTerminalQueryReplies: true,
    write: vi.fn(() => true),
    writeWithSettlement: vi.fn()
  }
}))

vi.mock('../provider/registry', () => ({
  getProviderForPty: () => provider
}))

const ptyId = 'rex-terminal'
const reply = '\x1b[1;1R'

beforeEach(() => {
  vi.clearAllMocks()
  provider.ownsTerminalQueryReplies = true
  provider.writeWithSettlement.mockReturnValue(WRITE_ACCEPTED)
})

describe('runtime writes with provider-owned replies and window handoff', () => {
  it('refuses duplicate replies before either type of write reaches Rex', async () => {
    expect(writePtyFromRuntimeController({}, ptyId, reply, 'query-reply')).toBe(false)
    await expect(
      Promise.resolve(
        writePtyFromRuntimeController({}, ptyId, reply, 'query-reply', {
          waitForSettlement: true
        })
      )
    ).resolves.toEqual({ outcome: 'refused', reason: 'provider_refused_write' })
    expect(provider.write).not.toHaveBeenCalled()
    expect(provider.writeWithSettlement).not.toHaveBeenCalled()
  })

  it('does not queue a duplicate reply behind a held input write', async () => {
    const pending = Promise.withResolvers<void>()
    const pendingHeldInputWriteByPty = new Map([[ptyId, pending.promise]])
    const deps = { pendingHeldInputWriteByPty }
    expect(writePtyFromRuntimeController(deps, ptyId, reply, 'query-reply')).toBe(false)
    expect(pendingHeldInputWriteByPty.get(ptyId)).toBe(pending.promise)
    pending.resolve()
    await pending.promise
    expect(provider.write).not.toHaveBeenCalled()
  })

  it('orders real writes behind the holding window and leaves standard query replies intact', async () => {
    const pending = Promise.withResolvers<void>()
    const deps = { pendingHeldInputWriteByPty: new Map([[ptyId, pending.promise]]) }
    const result = writePtyFromRuntimeController(deps, ptyId, 'echo hi', 'driving', {
      waitForSettlement: true
    })
    expect(provider.writeWithSettlement).not.toHaveBeenCalled()
    pending.resolve()
    await expect(result).resolves.toEqual(WRITE_ACCEPTED)
    expect(provider.writeWithSettlement).toHaveBeenCalledWith(ptyId, 'echo hi')

    provider.ownsTerminalQueryReplies = false
    expect(writePtyFromRuntimeController({}, ptyId, reply, 'query-reply')).toBe(true)
    expect(provider.write).toHaveBeenCalledWith(ptyId, reply)
  })
})
