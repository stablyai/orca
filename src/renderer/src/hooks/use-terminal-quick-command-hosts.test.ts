// @vitest-environment happy-dom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { RuntimeTerminalQuickCommands } from '@/store/terminals/quick-commands/terminal-quick-command-hosts'

type TestState = {
  executionHostId: ExecutionHostId
  loadRuntimeTerminalQuickCommands: Mock<() => Promise<void>>
  resolveExecutionHostId: Mock<() => ExecutionHostId>
  runtimeEnvironments: { id: string; name: string }[]
  runtimeStatusByEnvironmentId: Map<string, { connectionGeneration?: number }>
  runtimeTerminalQuickCommands: Map<string, RuntimeTerminalQuickCommands>
  settings: GlobalSettings | null
  subscribedSelectors: ((state: TestState) => unknown)[]
}

const testState = vi.hoisted((): TestState => {
  const buildHost: ExecutionHostId = 'runtime:build'
  return {
    executionHostId: buildHost,
    loadRuntimeTerminalQuickCommands: vi.fn(async () => {}),
    resolveExecutionHostId: vi.fn(() => buildHost),
    runtimeEnvironments: [],
    runtimeStatusByEnvironmentId: new Map(),
    runtimeTerminalQuickCommands: new Map(),
    settings: null,
    subscribedSelectors: []
  }
})

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: TestState) => unknown) => {
    testState.subscribedSelectors.push(selector)
    return selector(testState)
  }
}))

// The hook reads host statuses beside the store; here both come from the test state.
vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAppStoreWithHostStatuses: (
    selector: (state: TestState, statuses: TestState['runtimeStatusByEnvironmentId']) => unknown
  ) => selector(testState, testState.runtimeStatusByEnvironmentId)
}))

vi.mock('@/lib/workspace/ownership/worktree-runtime-owner', () => ({
  getExecutionHostIdForWorktree: () => testState.resolveExecutionHostId()
}))

import {
  useTerminalQuickCommandHosts,
  type TerminalQuickCommandHost
} from '../lib/terminal/quick-commands/use-terminal-quick-command-hosts'

let renderedHosts: TerminalQuickCommandHost[] = []

function Probe(): null {
  renderedHosts = useTerminalQuickCommandHosts('worktree-1', true).hosts
  return null
}

describe('useTerminalQuickCommandHosts', () => {
  let root: Root

  beforeEach(() => {
    testState.executionHostId = 'runtime:build'
    testState.loadRuntimeTerminalQuickCommands.mockClear()
    testState.resolveExecutionHostId.mockClear()
    testState.resolveExecutionHostId.mockImplementation(() => testState.executionHostId)
    testState.runtimeEnvironments = [{ id: 'build', name: 'Build Server' }]
    testState.runtimeStatusByEnvironmentId = new Map([['build', { connectionGeneration: 4 }]])
    testState.runtimeTerminalQuickCommands = new Map()
    testState.settings = getDefaultSettings('/tmp')
    testState.subscribedSelectors = []
    renderedHosts = []
    const container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    document.body.replaceChildren()
  })

  it('an Orca Cloud workspace offers only its sandbox, even before its commands load', async () => {
    testState.runtimeEnvironments = [{ id: 'build', name: 'Hello-World sandbox abcd1234' }]
    Object.assign(testState.runtimeEnvironments[0], { source: 'ephemeral-vm' })
    await act(async () => root.render(createElement(Probe)))
    expect(renderedHosts.map((host) => host.hostId)).toEqual(['runtime:build'])
    expect(renderedHosts[0]?.commands).toEqual([])
  })
})
