import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'

const rpc = vi.fn()
const toastError = vi.fn()
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc }))
vi.mock('sonner', () => ({ toast: { error: toastError, info: vi.fn() } }))
vi.mock('@/components/bots/bot-settings-open', () => ({ openBotSettings: vi.fn() }))
vi.mock('./bot-catalog', () => ({
  readBots: () => [],
  readBotsEnabled: () => false,
  refreshBotHost: vi.fn(async () => {})
}))
vi.mock('./bot-hosts', () => ({
  botHostTarget: (hostId: string) => hostId,
  forEachBotHost: vi.fn()
}))
vi.mock('./bots-changed-window-event', () => ({ onBotsChanged: () => () => {} }))
// The host is read once, when an answer fails; nothing subscribes to it.
const accessHost = vi.fn(
  (_hostId: string): { kind: 'this-computer' } | { kind: 'remote'; name: string | null } => ({
    kind: 'this-computer'
  })
)
vi.mock('@/components/bots/use-bot-access-place', () => ({
  readBotAccessHost: (hostId: string) => accessHost(hostId)
}))

const { decideAccessRequest } = await import('./bot-access-requests')
type HostAccessRequest = Parameters<typeof decideAccessRequest>[0]

let next = 0
function request(): HostAccessRequest {
  next += 1
  return {
    requestId: `r${next}`,
    botId: 'b1',
    source: 'slack',
    workspaceId: 'T1',
    workspaceName: 'Acme',
    requester: { id: 'U1', name: 'Dana', handle: 'dana', detail: '' },
    createdAt: 0,
    expiresAt: 1,
    hostId: LOCAL_EXECUTION_HOST_ID
  }
}

describe('decideAccessRequest failures', () => {
  beforeEach(() => {
    rpc.mockReset()
    toastError.mockReset()
    accessHost.mockReset()
    accessHost.mockReturnValue({ kind: 'remote', name: 'm4 air' })
  })

  it('closes an expired request silently, as before', async () => {
    rpc.mockResolvedValue({ ok: false, error: 'expired' })
    await decideAccessRequest(request(), 'granted')
    expect(toastError).not.toHaveBeenCalled()
  })

  it.each([
    ['full', 'Remove someone before adding Dana.'],
    ['granted_not_added', 'Access given, but Dana wasn’t added to Who can ask.'],
    ['signed_out', 'Sign in to Orca Cloud on m4 air to answer requests.'],
    ['not_this_host', 'Couldn’t save your answer. Try again.']
  ])('says what happened for %s', async (error, message) => {
    rpc.mockResolvedValue({ ok: false, error })
    await decideAccessRequest(request(), 'granted')
    expect(toastError).toHaveBeenCalledWith(message)
  })

  it('keeps the generic message when the host cannot be reached', async () => {
    rpc.mockRejectedValue(new Error('gone'))
    await decideAccessRequest(request(), 'declined')
    expect(toastError).toHaveBeenCalledWith('Couldn’t save your answer. Try again.')
  })

  it('says this computer when the bot runs locally', async () => {
    accessHost.mockReturnValue({ kind: 'this-computer' })
    rpc.mockResolvedValue({ ok: false, error: 'signed_out' })
    await decideAccessRequest(request(), 'granted')
    expect(toastError).toHaveBeenCalledWith(
      'Sign in to Orca Cloud on this computer to answer requests.'
    )
  })

  it('says the bot’s computer when a remote host’s name is unknown', async () => {
    accessHost.mockReturnValue({ kind: 'remote', name: null })
    rpc.mockResolvedValue({ ok: false, error: 'signed_out' })
    await decideAccessRequest(request(), 'granted')
    expect(toastError).toHaveBeenCalledWith(
      'Sign in to Orca Cloud on the bot’s computer to answer requests.'
    )
  })

  it('saves quietly on success, without reading the host', async () => {
    rpc.mockResolvedValue({ ok: true, value: undefined })
    await decideAccessRequest(request(), 'declined')
    expect(toastError).not.toHaveBeenCalled()
    expect(accessHost).not.toHaveBeenCalled()
  })

  it('reads the request’s own host once, only when the answer fails', async () => {
    rpc.mockResolvedValue({ ok: false, error: 'signed_out' })
    await decideAccessRequest(request(), 'granted')
    expect(accessHost.mock.calls).toEqual([['local']])
  })
})
