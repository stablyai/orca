// Guards STA-18285: each MCP terminal spawn queued its own rewrite of the whole pane file, so a burst
// of spawns behind a slow write replaced the same file once per spawn.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type * as AtomicFileWrite from '../../plugins/installation/plugin-atomic-file-write'

const disk = vi.hoisted(() => ({
  beforeWrite: vi.fn<() => Promise<void>>(),
  observeWrite: vi.fn<(completion: Promise<void>) => void>()
}))

vi.mock('../../plugins/installation/plugin-atomic-file-write', async (load) => {
  const real = await load<typeof AtomicFileWrite>()
  return {
    ...real,
    writePluginFileAtomically: async (
      ...args: Parameters<typeof real.writePluginFileAtomically>
    ) => {
      await disk.beforeWrite()
      const completion = real.writePluginFileAtomically(...args)
      disk.observeWrite(completion)
      return completion
    }
  }
})

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const pane = (index: number) => ({
  agent: 'claude',
  workspaceKey: null,
  workspaceId: `wt-${index}`,
  wsl: false,
  fingerprint: `fp-${index}`
})

// File replacements for `spawns` records that arrive while the first spawn's write is stuck.
async function writesForBurst(spawns: number): Promise<number> {
  const userData = mkdtempSync(join(tmpdir(), 'mcp-terminal-panes-'))
  dirs.push(userData)
  setAppEnvironment({
    getPath: () => userData,
    getAppPath: () => userData,
    getVersion: () => '0.0.0',
    isPackaged: () => true,
    getCliLauncherPath: () => null,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  vi.resetModules()
  const { terminalMcpPanes } = await import('./terminal-mcp-panes')
  const started = Promise.withResolvers<void>()
  const held = Promise.withResolvers<void>()
  const first = Promise.withResolvers<{ completion: Promise<void> }>()
  const burst = Promise.withResolvers<{ completion: Promise<void> }>()
  const last = Promise.withResolvers<{ completion: Promise<void> }>()
  const writes = [first, burst, last]
  let writeIndex = 0
  disk.beforeWrite
    .mockReset()
    .mockResolvedValue(undefined)
    .mockImplementationOnce(() => {
      started.resolve()
      return held.promise
    })
  disk.observeWrite.mockReset().mockImplementation((completion) => {
    writes[writeIndex]?.resolve({ completion })
    writeIndex += 1
  })
  terminalMcpPanes.record('pty-first', pane(-1))
  await started.promise
  for (let index = 0; index < spawns; index += 1) {
    terminalMcpPanes.record(`pty-${index}`, pane(index))
  }
  held.resolve()
  const file = join(userData, 'mcp-terminal-panes.json')
  const saved = (): Record<string, unknown> => {
    const written: { panes: Record<string, unknown> } = JSON.parse(readFileSync(file, 'utf8'))
    return written.panes
  }
  // Read only after the replace completes so the test cannot contend with it on Windows.
  const { completion: firstCompletion } = await first.promise
  await firstCompletion
  const { completion: burstCompletion } = await burst.promise
  await burstCompletion
  const panes = saved()
  expect(Object.keys(panes)).toHaveLength(Math.min(spawns + 1, 500))
  expect(panes[`pty-${spawns - 1}`]).toEqual(pane(spawns - 1))
  // A later spawn's write runs after every write queued before it, so the count is final then.
  terminalMcpPanes.record('pty-last', pane(spawns))
  const { completion: lastCompletion } = await last.promise
  await lastCompletion
  expect(saved()['pty-last']).toEqual(pane(spawns))
  return disk.beforeWrite.mock.calls.length
}

it('replaces the pane file once for a burst of spawns behind a stuck write', async () => {
  // The stuck write, the burst's one write, and the later spawn's.
  expect(await writesForBurst(40)).toBe(3)
  expect(await writesForBurst(400)).toBe(3)
})
