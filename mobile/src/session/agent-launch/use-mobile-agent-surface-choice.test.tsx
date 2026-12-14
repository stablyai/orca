import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { useMobileAgentSurfaceChoice } from './use-mobile-agent-surface-choice'

const registered = vi.hoisted(() => {
  const state: { rows: { agent: string }[] | undefined } = { rows: undefined }
  return state
})

vi.mock('../native-chat/agent-session/use-mobile-registered-agent', () => ({
  useMobileRegisteredAgents: () => registered.rows
}))
const stored = vi.hoisted(() => {
  const state: { pick: 'chat' | 'terminal' | null } = { pick: null }
  return state
})
vi.mock('../../storage/session-view-preferences', () => ({
  loadNewAgentSurface: async () => stored.pick,
  saveNewAgentSurface: async () => {}
}))

let renderer: ReactTestRenderer | undefined

afterEach(async () => {
  await act(async () => renderer?.unmount())
  renderer = undefined
  registered.rows = undefined
  stored.pick = null
})

async function renderChoice(
  requireListedChatAgents: boolean | undefined
): Promise<{ offered: boolean; sent: boolean | undefined }> {
  let offered = false
  let sent: boolean | undefined
  function Probe(): null {
    const { surfaces, surfaceChoice } = useMobileAgentSurfaceChoice({
      client: createFakeRpcClient(),
      connected: true,
      structuredHost: true,
      hostSettings: { nativeChatDefaults: null },
      agents: ['claude'],
      open: true,
      prefetch: false,
      requireListedChatAgents
    })
    offered = surfaceChoice !== null
    sent = surfaces?.nativeChatDefaultFor('claude')
    return null
  }
  await act(async () => {
    renderer = create(<Probe />)
  })
  return { offered, sent }
}

it('waits for the host to list its chat agents when asked to', async () => {
  expect((await renderChoice(true)).offered).toBe(false)
})

it.each([
  ['chat', true],
  ['terminal', false]
] as const)('sends the saved %s pick for a create before the list arrives', async (pick, sent) => {
  stored.pick = pick
  expect(await renderChoice(true)).toEqual({ offered: false, sent })
})

it('offers the pick once the list names the agent', async () => {
  registered.rows = [{ agent: 'claude' }]
  expect((await renderChoice(true)).offered).toBe(true)
})

it('keeps New tab offering the pick before the list arrives', async () => {
  expect((await renderChoice(undefined)).offered).toBe(true)
})
