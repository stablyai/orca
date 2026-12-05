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
vi.mock('../../storage/session-view-preferences', () => ({
  loadNewAgentSurface: async () => null,
  saveNewAgentSurface: async () => {}
}))

let renderer: ReactTestRenderer | undefined

afterEach(async () => {
  await act(async () => renderer?.unmount())
  renderer = undefined
  registered.rows = undefined
})

async function offeredChoice(requireListedChatAgents: boolean | undefined): Promise<boolean> {
  let offered = false
  function Probe(): null {
    const { surfaceChoice } = useMobileAgentSurfaceChoice({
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
    return null
  }
  await act(async () => {
    renderer = create(<Probe />)
  })
  return offered
}

it('waits for the host to list its chat agents when asked to', async () => {
  expect(await offeredChoice(true)).toBe(false)
})

it('offers the pick once the list names the agent', async () => {
  registered.rows = [{ agent: 'claude' }]
  expect(await offeredChoice(true)).toBe(true)
})

it('keeps New tab offering the pick before the list arrives', async () => {
  expect(await offeredChoice(undefined)).toBe(true)
})
