import { afterEach, describe, expect, it, vi } from 'vitest'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  call,
  clearStructuredHostStub,
  hostStub
} from '../protocol/structured-agent-session-rpc.test-fixture'
import {
  envelope,
  sendParams,
  STRUCTURED_MOBILE_CLIENT
} from '../protocol/structured-agent-session-rpc-client.test-fixture'

const BOT_HOME = 'bot-home-workspace'

// Before the release only a bot chat may pick another agent, so only its picks meet the audience check.
function installHost(workspaceId: string) {
  const host = hostStub()
  const send = vi.fn(async () => ({ ok: false, code: 'stub' }))
  const setTargetSelection = vi.fn(async () => ({ ok: false, code: 'stub' }))
  Object.assign(host, { send, mutations: { setTargetSelection } })
  const deps: unknown = Reflect.get(host, 'deps')
  const store = Reflect.get(deps as object, 'store') as { getRecord: ReturnType<typeof vi.fn> }
  store.getRecord.mockReturnValue({ location: { workspaceId } })
  Object.assign(deps as object, {
    isProviderSwitchReleased: () => false,
    isBotHome: (id: string) => id === BOT_HOME
  })
  setStructuredAgentSessionHost(host)
  return { send, setTargetSelection }
}

const piPick = { agent: 'pi' }
const sendWithPick = () =>
  call('agentSession.send', sendParams({ targetSelection: piPick }), STRUCTURED_MOBILE_CLIENT)
const stagePick = () =>
  call(
    'agentSession.setTargetSelection',
    { envelope: envelope(), targetSelection: piPick },
    STRUCTURED_MOBILE_CLIENT
  )

afterEach(clearStructuredHostStub)

describe('a phone that cannot run pi picks it on a chat', () => {
  it('is refused on a bot chat before the release, for a send and a staged pick', async () => {
    const { send, setTargetSelection } = installHost(BOT_HOME)
    await expect(sendWithPick()).resolves.toMatchObject({ ok: false })
    await expect(stagePick()).resolves.toMatchObject({ ok: false })
    expect(send).not.toHaveBeenCalled()
    expect(setTargetSelection).not.toHaveBeenCalled()
  })

  it('reaches the host on an ordinary chat, whose pick the host refuses itself', async () => {
    const { send, setTargetSelection } = installHost('ordinary-workspace')
    await sendWithPick()
    await stagePick()
    expect(send).toHaveBeenCalledTimes(1)
    expect(setTargetSelection).toHaveBeenCalledTimes(1)
  })
})
