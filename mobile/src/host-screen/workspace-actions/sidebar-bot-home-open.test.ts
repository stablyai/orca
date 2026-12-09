import { describe, expect, it, vi } from 'vitest'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/chat-pane-address'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { rpcClientForExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { openSidebarBotHome, type SidebarBotHomeRow } from './sidebar-bot-home-open'

const RELAY_CAPS = [MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY] as const

const MAC_HERMES_BOT_ID = 'd7373108-dd94-4fe0-ba4a-15d896f97af0'
const ORCA_HA_HERMES_BOT_ID = '95a659c5-bcbb-44a9-8d77-18cd8755f774'
const ORCA_HA_CHAT_ID = 'ff87821d-21ef-4217-964d-e1ca6a38a1d9'

const macHermesRow: SidebarBotHomeRow = {
  worktreeId: 'folder:mac-hermes-home',
  hostId: 'local',
  displayName: 'Hermes',
  repo: 'Hermes'
}

const orcaHaHermesRow: SidebarBotHomeRow = {
  worktreeId: 'folder:47ce661d-0000-4000-8000-000000000001',
  hostId: 'runtime:orca-ha',
  displayName: 'Hermes',
  repo: 'Hermes'
}

describe('openSidebarBotHome', () => {
  it('opens a same-named bot on a non-active relayed host via bots.chat.open on that host', async () => {
    const client = createFakeRpcClient()
    const openWorktreeSession = vi.fn()

    const pending = openSidebarBotHome(orcaHaHermesRow, ORCA_HA_HERMES_BOT_ID, null, {
      connected: true,
      clientForRow: (row) => rpcClientForExecutionHost(client, RELAY_CAPS, row.hostId),
      openWorktreeSession
    })

    expect(client.requests).toHaveLength(1)
    expect(client.requests[0]?.method).toBe('bots.chat.open')
    expect(client.requests[0]?.args[1]).toEqual({ botId: ORCA_HA_HERMES_BOT_ID })
    expect(client.requests[0]?.args[2]).toMatchObject({
      envelope: { executionHost: 'runtime:orca-ha' }
    })

    client.requests[0]?.resolve({
      id: 'rpc-1',
      ok: true,
      result: { sessionId: ORCA_HA_CHAT_ID }
    })
    await pending

    expect(openWorktreeSession).toHaveBeenCalledTimes(1)
    expect(openWorktreeSession).toHaveBeenCalledWith(orcaHaHermesRow, chatPaneKey(ORCA_HA_CHAT_ID))
  })

  it('routes a same-named bot on the active host without a relayed executionHost envelope', async () => {
    const client = createFakeRpcClient()
    const openWorktreeSession = vi.fn()
    const macChatId = '11111111-2222-4333-8444-555555555555'

    const pending = openSidebarBotHome(macHermesRow, MAC_HERMES_BOT_ID, macChatId, {
      connected: true,
      clientForRow: (row) => rpcClientForExecutionHost(client, RELAY_CAPS, row.hostId),
      openWorktreeSession
    })

    expect(client.requests).toHaveLength(1)
    expect(client.requests[0]?.method).toBe('bots.chat.open')
    expect(client.requests[0]?.args[1]).toEqual({ botId: MAC_HERMES_BOT_ID })
    expect(client.requests[0]?.args[2]?.envelope?.executionHost).toBeUndefined()

    client.requests[0]?.resolve({
      id: 'rpc-1',
      ok: true,
      result: { sessionId: macChatId }
    })
    await pending

    expect(openWorktreeSession).toHaveBeenCalledWith(macHermesRow, chatPaneKey(macChatId))
  })

  it('drops navigation when a newer tap supersedes an in-flight bots.chat.open', async () => {
    const client = createFakeRpcClient()
    const openWorktreeSession = vi.fn()
    let current = true

    const pending = openSidebarBotHome(orcaHaHermesRow, ORCA_HA_HERMES_BOT_ID, ORCA_HA_CHAT_ID, {
      connected: true,
      clientForRow: (row) => rpcClientForExecutionHost(client, RELAY_CAPS, row.hostId),
      openWorktreeSession,
      isCurrent: () => current
    })

    current = false
    client.requests[0]?.resolve({
      id: 'rpc-1',
      ok: true,
      result: { sessionId: ORCA_HA_CHAT_ID }
    })
    await pending

    expect(openWorktreeSession).not.toHaveBeenCalled()
  })

  it('falls back to the listed chatSessionId immediately when disconnected', async () => {
    const client = createFakeRpcClient()
    const openWorktreeSession = vi.fn()

    await openSidebarBotHome(orcaHaHermesRow, ORCA_HA_HERMES_BOT_ID, ORCA_HA_CHAT_ID, {
      connected: false,
      clientForRow: (row) => rpcClientForExecutionHost(client, RELAY_CAPS, row.hostId),
      openWorktreeSession
    })

    expect(client.requests).toHaveLength(0)
    expect(openWorktreeSession).toHaveBeenCalledWith(orcaHaHermesRow, chatPaneKey(ORCA_HA_CHAT_ID))
  })
})
