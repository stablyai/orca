// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'

const host = vi.hoisted(() => ({
  program: 'missing',
  front: null as string | null,
  frame: null as ((frame: unknown) => void) | null
}))
const publish = (): void =>
  host.frame?.({
    type: 'availability',
    agents: [{ agent: 'pi', state: 'unknown', chatProgram: host.program }]
  })
vi.mock('@/runtime/rpc/subscriptions/runtime-rpc-subscribe', () => ({
  subscribeRuntimeRpc: async (
    _target: unknown,
    _method: string,
    _params: unknown,
    handlers: { onEvent: (frame: unknown) => void }
  ) => {
    host.frame = handlers.onEvent
    publish()
    return { unsubscribe: () => {} }
  }
}))
vi.mock('@/lib/agent-session/launch/inventory/agent-detection-target-inventory', () => ({
  readAgentInventoryForTarget: () => ({ state: 'successful', ids: [] })
}))
vi.mock('@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection', () => ({
  inspectRuntimeTerminalProcess: async (ptyId: string) =>
    ptyId === 'installer-pty' && host.front
      ? { foregroundProcess: host.front, hasChildProcesses: true, childProcessEvidence: 'children' }
      : { foregroundProcess: null, hasChildProcesses: false, idleShellProven: true }
}))

import { dispatchTerminalCommandFinishedEvent } from '@/lib/terminal/output/terminal-command-finished-event'
import { useAppStore } from '@/store'
import {
  agentInstallKey,
  lookAgainForAgent,
  readAgentTerminalInstall,
  startAgentTerminalInstall
} from './agent-terminal-install'

const INSTALLER = '11111111-1111-4111-8111-111111111111'
const SPLIT = '22222222-2222-4222-8222-222222222222'
const subject = { target: { kind: 'local' as const }, agent: 'pi', worktreeId: 'wt' }
const phase = () => readAgentTerminalInstall(agentInstallKey(subject.target, 'pi'))?.phase

function showTerminal(root: unknown): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the install reads.
  useAppStore.setState({
    tabsByWorktree: { wt: [{ id: 'tab', ptyId: 'installer-pty' }] },
    terminalLayoutsByTabId: {
      tab: { root, ptyIdsByLeafId: { [INSTALLER]: 'installer-pty', [SPLIT]: 'split-pty' } }
    },
    refreshDetectedAgents: async () => {
      setTimeout(publish, 0)
      return []
    }
  } as never)
}

beforeEach(() => {
  host.program = 'missing'
  host.front = 'curl'
  showTerminal({ type: 'leaf', leafId: INSTALLER })
  startAgentTerminalInstall(subject, { tabId: 'tab', createdAt: 0, leafId: INSTALLER })
})

// Either mistake tells a person that a working install failed, or never lets them write to it.
it('ends when the installer starts the agent, and only once the computer has it', async () => {
  host.front = 'pi'
  await lookAgainForAgent(subject)
  expect(phase()).toBe('running')

  startAgentTerminalInstall(subject, { tabId: 'tab', createdAt: 0, leafId: INSTALLER })
  host.program = 'available'
  await lookAgainForAgent(subject)
  expect(phase()).toBeUndefined()
})

it('ignores a command that finishes in another pane of the installer tab', async () => {
  showTerminal({
    type: 'split',
    direction: 'horizontal',
    first: { type: 'leaf', leafId: INSTALLER },
    second: { type: 'leaf', leafId: SPLIT }
  })
  dispatchTerminalCommandFinishedEvent('wt', 0, `tab:${SPLIT}`)
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(phase()).toBe('running')

  dispatchTerminalCommandFinishedEvent('wt', 1, `tab:${INSTALLER}`)
  await vi.waitFor(() => expect(phase()).toBe('failed'))
})
