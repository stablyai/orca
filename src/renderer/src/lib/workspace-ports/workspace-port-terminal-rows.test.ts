import { describe, expect, it } from 'vitest'
import type { WorkspacePort } from '../../../../shared/workspace/ports/workspace-ports'
import type { TerminalTabPtyOwnershipState } from '@/lib/workspace/tabs/terminal-tab-for-pty-id'
import { makeLayout, makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { getTerminalLaunchedPorts, resolvePortTerminalTarget } from './workspace-port-terminal-rows'

const owner = {
  worktreeId: 'wt-1',
  repoId: 'repo-1',
  displayName: 'app',
  path: '/repo/app',
  confidence: 'cwd' as const
}

function workspacePort(
  port: number,
  bindHost: string,
  extra: { advertisedUrl?: string; advertisedPtyId?: string } = {}
): WorkspacePort {
  return {
    id: `${bindHost}:${port}`,
    bindHost,
    connectHost: 'localhost',
    port,
    pid: port,
    processName: 'node',
    protocol: 'http',
    kind: 'workspace',
    owner,
    ...extra
  }
}

describe('getTerminalLaunchedPorts', () => {
  it('keeps only ports whose URL a workspace terminal printed, one per port, lowest first', () => {
    const metro = { advertisedUrl: 'http://localhost:8082', advertisedPtyId: 'pty-metro' }
    const vite = { advertisedUrl: 'http://localhost:5173', advertisedPtyId: 'pty-vite' }
    const ports: WorkspacePort[] = [
      workspacePort(51664, '127.0.0.1'),
      workspacePort(8082, '127.0.0.1', metro),
      workspacePort(8082, '::1', metro),
      workspacePort(5173, 'localhost', vite),
      { ...workspacePort(3000, '0.0.0.0'), kind: 'external' }
    ]

    expect(
      getTerminalLaunchedPorts(ports).map((port) => [port.port, port.advertisedPtyId])
    ).toEqual([
      [5173, 'pty-vite'],
      [8082, 'pty-metro']
    ])
  })
})

describe('resolvePortTerminalTarget', () => {
  const state: TerminalTabPtyOwnershipState = {
    tabsByWorktree: { 'wt-1': [makeTab({ id: 'tab-1', worktreeId: 'wt-1' })] },
    ptyIdsByTabId: { 'tab-1': ['pty-shell', 'pty-metro'] },
    terminalLayoutsByTabId: {
      'tab-1': { ...makeLayout(), ptyIdsByLeafId: { 'leaf-a': 'pty-shell', 'leaf-b': 'pty-metro' } }
    }
  }

  it('targets the split pane that runs the server, not just its tab', () => {
    expect(resolvePortTerminalTarget(state, 'wt-1', 'pty-metro', null)).toEqual({
      worktreeId: 'wt-1',
      tabId: 'tab-1',
      leafId: 'leaf-b',
      executionHostId: null
    })
  })

  it('returns null once the terminal that printed the URL is gone', () => {
    expect(resolvePortTerminalTarget(state, 'wt-1', 'pty-closed', null)).toBeNull()
  })
})
