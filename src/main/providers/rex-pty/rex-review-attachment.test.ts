import { describe, expect, it, vi } from 'vitest'
import { RexPtyProvider } from './rex-pty-provider'
import { RexSessionStore } from './rex-session-store'
import { RexThemeController } from './rex-theme'
import { RexRpcGuardRefusal } from './rex-control'
import { RexAttachmentState } from './rex-attachment-state'
import type { RexFreshSession } from './rex-fresh-session'
import { validateRexFreshLaunch } from './rex-fresh-validation'
import { createRexSessionParser } from './rex-session-parser'

class TestAttachments extends RexAttachmentState {
  markLost = vi.fn()
  install(session: RexFreshSession) {
    this.sessions.set(session.id, session)
  }
}
function fixture() {
  const data = { close: vi.fn() }
  const control = { isClosed: false, call: vi.fn(), close: vi.fn() }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this isolated fixture provides exactly the transport and record members exercised by the tests; no native transport is constructed.
  const session = {
    id: 'fixture',
    sessionId: 's',
    blockId: 'b',
    record: { incarnationId: 'i' },
    data,
    control,
    lost: false,
    closing: false
  } as unknown as RexFreshSession
  return { session, data, control }
}
class TestProvider extends RexPtyProvider {
  install(session: RexFreshSession) {
    this.sessions.set(session.id, session)
  }
}
function providerFixture() {
  const provider = new TestProvider(
    '/unused/socket',
    new RexSessionStore('/unused/store'),
    async () => {
      throw new Error('unexpected decode')
    }
  )
  const state = fixture()
  provider.install(state.session)
  return { provider, ...state }
}
describe('Rex review regressions', () => {
  it('detaches a closed cached control without issuing an RPC', async () => {
    const provider = new TestAttachments()
    const { session, control, data } = fixture()
    control.isClosed = true
    control.call.mockRejectedValue(new Error('closed'))
    provider.install(session)
    await provider.detach(session.id)
    expect(control.call).not.toHaveBeenCalled()
    expect(data.close).toHaveBeenCalledOnce()
    expect(provider.hasPty(session.id)).toBe(false)
  })
  it('does not lose a replacement attachment after a stale resize failure', async () => {
    const provider = new TestAttachments()
    const { session, control } = fixture()
    const result = Promise.withResolvers<unknown>()
    control.call.mockReturnValue(result.promise)
    provider.install(session)
    provider.resize(session.id, 80, 24)
    session.data = fixture().session.data
    result.reject(new Error('old resize'))
    await Promise.resolve()
    expect(provider.markLost).not.toHaveBeenCalled()
    control.call.mockRejectedValue(new Error('current resize'))
    provider.resize(session.id, 80, 24)
    await Promise.resolve()
    expect(provider.markLost).toHaveBeenCalledWith(session)
  })
  it('reports an ambiguous old write without closing the replacement stream', async () => {
    const { provider, session, control } = providerFixture()
    const sent = Promise.withResolvers<unknown>()
    control.call.mockReturnValue(sent.promise)
    const writing = provider.writeWithSettlement(session.id, 'a')
    await vi.waitFor(() => expect(control.call).toHaveBeenCalledOnce())
    const replacement = fixture()
    session.data = replacement.session.data
    sent.reject(new Error('old write'))
    expect(await writing).toMatchObject({ outcome: 'unverifiable' })
    expect(session.lost).toBe(false)
    expect(replacement.data.close).not.toHaveBeenCalled()
    expect(control.close).not.toHaveBeenCalled()
    control.call.mockRejectedValue(new Error('current write'))
    expect(await provider.writeWithSettlement(session.id, 'b')).toMatchObject({
      outcome: 'unverifiable'
    })
    expect(session.lost).toBe(true)
    expect(replacement.data.close).toHaveBeenCalledOnce()
  })
  it('notifies a legacy refused write without revoking a healthy attachment', async () => {
    const { provider, session, control, data } = providerFixture()
    const refused = vi.fn()
    provider.onWriteUnavailable(refused)
    control.call.mockRejectedValue(new RexRpcGuardRefusal())
    expect(provider.write(session.id, 'a')).toBe(true)
    await vi.waitFor(() => expect(refused).toHaveBeenCalledWith({ id: session.id }))
    expect(session.lost).toBe(false)
    expect(data.close).not.toHaveBeenCalled()
    expect(control.close).not.toHaveBeenCalled()
  })
  it.skipIf(process.platform === 'win32')(
    'accepts inert runtime command delivery but not active commands',
    () => {
      const opts = { cols: 80, rows: 24, commandDelivery: 'provider' as const }
      expect(() => validateRexFreshLaunch(opts)).not.toThrow()
      expect(() => validateRexFreshLaunch({ ...opts, command: 'fixture' })).toThrow()
      expect(() => validateRexFreshLaunch({ ...opts, commandDelivery: 'renderer' })).toThrow()
    }
  )
  it('sends only the latest theme after a failed older update', async () => {
    const { session, control } = fixture()
    session.clientId = 'fixture-owner'
    const previous = Promise.withResolvers<unknown>()
    control.call
      .mockResolvedValueOnce({ owner: session.clientId })
      .mockReturnValueOnce(previous.promise)
      .mockResolvedValueOnce({ owner: session.clientId })
      .mockResolvedValueOnce(undefined)
    const theme = new RexThemeController()
    theme.update({ foreground: '#111111', background: '#222222' }, [session])
    await vi.waitFor(() => expect(control.call).toHaveBeenCalledTimes(2))
    const completed = theme.apply(session)
    theme.update({ foreground: '#aaaaaa', background: '#bbbbbb' }, [session])
    previous.reject(new Error('old theme failed'))
    await completed
    expect(
      control.call.mock.calls
        .filter(([method]) => method.endsWith('.set_theme'))
        .map(([, payload]) => payload.args)
    ).toEqual([
      { foreground: '#111111', background: '#222222' },
      { foreground: '#aaaaaa', background: '#bbbbbb' }
    ])
  })
  it('isolates throwing exit subscribers and still reclaims', () => {
    const { session } = fixture()
    const after = vi.fn(),
      reclaim = vi.fn()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const parser = createRexSessionParser(
        session,
        42n,
        new Set(),
        new Set([
          () => {
            throw new Error('fixture')
          },
          after
        ]),
        reclaim
      )
      parser.feed(Buffer.from('\x1b_rex1;42;{"type":"child_exited","exit_code":0}\x1b\\'))
      expect(after).toHaveBeenCalledOnce()
      expect(reclaim).toHaveBeenCalledOnce()
    } finally {
      warn.mockRestore()
    }
  })
})
