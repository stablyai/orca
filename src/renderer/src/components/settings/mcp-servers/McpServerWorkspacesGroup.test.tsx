// @vitest-environment happy-dom
// #66929: "Workspaces added later" on still leaves a bot without the server until its own switch is on.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { McpServerWorkspacesGroup } from './McpServerWorkspacesGroup'

const botsEnabled = vi.hoisted(() => ({ value: true }))
vi.mock('@/lib/bot-catalog', () => ({ useBotsEnabled: () => botsEnabled.value }))

const server = {
  id: 'linear-0000000001',
  name: 'linear',
  detail: 'https://mcp.linear.app/mcp',
  transport: 'http' as const,
  remote: false,
  agentsOff: [],
  workspaces: { later: true, on: [], off: [] },
  sharedProcess: false
}

function renderGroup(): void {
  render(
    <McpServerWorkspacesGroup
      target={{ kind: 'local' }}
      server={server}
      workspaces={[{ key: 'folder:atlas', name: 'Atlas', kind: 'folder' }]}
    />
  )
}

afterEach(() => {
  cleanup()
  botsEnabled.value = true
})

describe('McpServerWorkspacesGroup', () => {
  it('says bots need their own switch when bots are on', () => {
    renderGroup()
    expect(screen.getByText('All workspaces')).toBeTruthy()
    expect(
      screen.getByText('Bots also need “Your MCP servers” on in each bot’s Tools settings.')
    ).toBeTruthy()
  })

  it('says nothing about bots when bots are off', () => {
    botsEnabled.value = false
    renderGroup()
    expect(screen.getByText('All workspaces')).toBeTruthy()
    expect(screen.queryByText(/Bots also need/)).toBeNull()
  })
})
