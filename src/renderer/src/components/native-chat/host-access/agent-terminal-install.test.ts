// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'

const host = vi.hoisted(
  (): { program: string; front: string; frame: (frame: unknown) => void } => ({
    program: 'missing',
    front: 'curl',
    frame: () => {}
  })
)
const publish = (): void =>
  host.frame({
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
vi.mock('@/runtime/hosted-terminals/creation/web-runtime-terminal-creation', () => ({
  createWebRuntimeSessionTerminalOnHost: async () => ({
    status: 'created',
    mirroredTabId: 'remote-tab',
    leafId: INSTALLER
  })
}))
vi.mock('@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection', () => ({
  inspectRuntimeTerminalProcess: async (ptyId: string) =>
    ptyId === 'installer-pty'
      ? { foregroundProcess: host.front, hasChildProcesses: true, childProcessEvidence: 'children' }
      : ptyId === 'busy-split-pty'
        ? { foregroundProcess: 'vim', hasChildProcesses: true, childProcessEvidence: 'children' }
        : { foregroundProcess: null, hasChildProcesses: false, idleShellProven: true }
}))

import { STRUCTURED_AGENT_SESSION_AVAILABILITY_RUNTIME_CAPABILITY as AVAILABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { dispatchTerminalCommandFinishedEvent } from '@/lib/terminal/output/terminal-command-finished-event'
import { useAppStore } from '@/store'
import {
  agentInstallKey,
  checkAgentProgram,
  lookAgainForAgent,
  readAgentTerminalInstall,
  startAgentTerminalInstall
} from './agent-terminal-install'
import {
  isHostCommandPane,
  readHostCommandTab,
  useNativeChatHostCommandTerminal
} from './native-chat-host-command-terminal'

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
  // Waits behind any check that command started.
  await checkAgentProgram(subject, true)
  expect(phase()).toBe('running')

  dispatchTerminalCommandFinishedEvent('wt', 1, `tab:${INSTALLER}`)
  await vi.waitFor(() => expect(phase()).toBe('failed'))
})

it('captures the installer pane at creation so splitting and closing it before any check detects exit without binding the surviving sibling', async () => {
  const { result, unmount } = renderHook(() =>
    useNativeChatHostCommandTerminal({ target: subject.target, worktreeId: 'wt' })
  )
  try {
    const installCmd = 'curl -fsSL https://pi.dev/install.sh | sh'
    expect(await result.current?.open(installCmd)).toBe(true)

    const commandTab = readHostCommandTab(subject.target, 'wt', installCmd)
    expect(commandTab).toBeDefined()
    const createdRoot = useAppStore.getState().terminalLayoutsByTabId[commandTab!.tabId]?.root
    expect(createdRoot?.type).toBe('leaf')
    const originalLeafId = createdRoot?.type === 'leaf' ? createdRoot.leafId : ''
    expect(originalLeafId).not.toBe('')

    startAgentTerminalInstall(subject, commandTab)

    // Split before any completion event or progress check, then close the original installer pane.
    commandTab!.createdAt = 0
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the install reads.
    useAppStore.setState({
      tabsByWorktree: { wt: [{ id: commandTab!.tabId, ptyId: 'busy-split-pty' }] },
      pendingStartupByTabId: {},
      terminalLayoutsByTabId: {
        [commandTab!.tabId]: {
          root: { type: 'leaf', leafId: SPLIT },
          ptyIdsByLeafId: { [SPLIT]: 'busy-split-pty' }
        }
      }
    } as never)

    expect(isHostCommandPane(commandTab!, `${commandTab!.tabId}:${SPLIT}`)).toBe(false)
    expect(commandTab!.leafId).toBe(originalLeafId)

    await lookAgainForAgent(subject)
    expect(phase()).toBe('failed')
  } finally {
    unmount()
  }
})

it('binds leafId from hosted terminal creation before the mirrored tab layout reaches the store', async () => {
  const remoteSubject = {
    target: { kind: 'environment' as const, environmentId: 'env-1' },
    agent: 'pi',
    worktreeId: 'wt'
  }
  const { result, unmount } = renderHook(() =>
    useNativeChatHostCommandTerminal({ target: remoteSubject.target, worktreeId: 'wt' })
  )
  try {
    const installCmd = 'curl -fsSL https://pi.dev/install.sh | sh'
    expect(useAppStore.getState().terminalLayoutsByTabId['remote-tab']).toBeUndefined()
    expect(await result.current?.open(installCmd)).toBe(true)

    const commandTab = readHostCommandTab(remoteSubject.target, 'wt', installCmd)
    expect(commandTab).toBeDefined()
    expect(commandTab!.tabId).toBe('remote-tab')
    expect(commandTab!.leafId).toBe(INSTALLER)
    expect(isHostCommandPane(commandTab!, `remote-tab:${INSTALLER}`)).toBe(true)
    expect(isHostCommandPane(commandTab!, `remote-tab:${SPLIT}`)).toBe(false)

    startAgentTerminalInstall(remoteSubject, commandTab)

    commandTab!.createdAt = 0
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the install reads.
    useAppStore.setState({
      tabsByWorktree: { wt: [{ id: 'remote-tab', ptyId: 'busy-split-pty' }] },
      pendingStartupByTabId: {},
      terminalLayoutsByTabId: {
        'remote-tab': {
          root: { type: 'leaf', leafId: SPLIT },
          ptyIdsByLeafId: { [SPLIT]: 'busy-split-pty' }
        }
      },
      runtimeStatusByEnvironmentId: new Map([
        [
          'env-1',
          {
            status: { runtimeId: 'rt-1', capabilities: [AVAILABILITY] },
            checkedAt: 1
          }
        ]
      ]),
      refreshRuntimeDetectedAgents: async () => {
        setTimeout(publish, 0)
        return []
      }
    } as never)

    expect(isHostCommandPane(commandTab!, `remote-tab:${SPLIT}`)).toBe(false)
    expect(commandTab!.leafId).toBe(INSTALLER)

    await lookAgainForAgent(remoteSubject)
    expect(readAgentTerminalInstall(agentInstallKey(remoteSubject.target, 'pi'))?.phase).toBe(
      'failed'
    )
  } finally {
    unmount()
  }
})
