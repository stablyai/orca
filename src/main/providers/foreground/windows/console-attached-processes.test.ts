import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'

const { forkProcess, spawnProcess, bunAot } = vi.hoisted(() => ({
  forkProcess: vi.fn(),
  spawnProcess: vi.fn(),
  bunAot: { enabled: false }
}))

vi.mock('@orca/process-host', () => ({ spawnProcess }))
vi.mock('@orca/process-host/fork-process', () => ({ forkProcess }))
// install-sibling-require calls all three helpers when loaded and inside nodeModeEnv().
vi.mock('../../../../shared/runtime/bun-compiled-executable', () => ({
  isBunAotExecutable: () => bunAot.enabled,
  isBunCompiledExecutable: () => bunAot.enabled,
  isBunStandaloneRuntime: () => false
}))

import { readWindowsConsoleAttachedProcessIds } from './console-attached-processes'

const AGENT_PATH = '/resources/node_modules/node-pty/lib/conpty_console_list_agent.js'

function helperChild(pid: number): EventEmitter {
  return Object.assign(new EventEmitter(), { pid, kill: vi.fn() })
}

afterEach(() => {
  bunAot.enabled = false
  vi.mocked(forkProcess).mockReset()
  vi.mocked(spawnProcess).mockReset()
})

it('launches the console list helper through run-script under the Bun AOT runtime', async () => {
  bunAot.enabled = true
  const child = helperChild(500)
  spawnProcess.mockReturnValue(child)
  forkProcess.mockReturnValue(helperChild(502))
  const read = readWindowsConsoleAttachedProcessIds(1234, { resolveAgentPath: () => AGENT_PATH })
  expect(spawnProcess).toHaveBeenCalledTimes(1)
  const spec = spawnProcess.mock.calls[0][0]
  expect(spec.program).toBe(process.execPath)
  expect(spec.args).toEqual(['--orca-internal-child', 'run-script', AGENT_PATH, '1234'])
  expect(spec.stdio).toEqual(['pipe', 'pipe', 'pipe', 'ipc'])
  expect(spec.env?.ELECTRON_RUN_AS_NODE).toBe('1')
  expect(forkProcess).not.toHaveBeenCalled()
  child.emit('message', { consoleProcessList: [1234, 500] })
  await expect(read).resolves.toEqual(new Set([1234]))
})

it('keeps forking the helper outside the Bun AOT runtime', async () => {
  const child = helperChild(501)
  forkProcess.mockReturnValue(child)
  const read = readWindowsConsoleAttachedProcessIds(1234, { resolveAgentPath: () => AGENT_PATH })
  expect(forkProcess).toHaveBeenCalledWith({
    modulePath: AGENT_PATH,
    args: ['1234'],
    stdio: ['pipe', 'pipe', 'pipe', 'ipc']
  })
  expect(spawnProcess).not.toHaveBeenCalled()
  child.emit('message', { consoleProcessList: [1234, 501] })
  await expect(read).resolves.toEqual(new Set([1234]))
})
