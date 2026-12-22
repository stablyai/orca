import { beforeEach, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { startOrchestrationBridge } from './start-orchestration-bridge'

const install = vi.hoisted(() => vi.fn())
// The real install needs Electron's window and dialog.
vi.mock('./install-orchestration-bridge', () => ({ installOrchestrationBridge: install }))

const uninstall = (): void => {}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only handed on to the mocked install.
const runtime = {} as OrcaRuntimeService
const start = (flag: string | undefined, isServeMode = false) =>
  startOrchestrationBridge({
    flag,
    isServeMode,
    runtime,
    userDataPath: '/data',
    workspacesRoot: () => '/workspaces'
  })

beforeEach(() => {
  install.mockReset().mockReturnValue(uninstall)
})

it('installs only for the exact flag, and never on a headless serve', async () => {
  for (const flag of [undefined, '', '0', 'true']) {
    expect(await start(flag)).toBeNull()
  }
  expect(await start('1', true)).toBeNull()
  expect(install).not.toHaveBeenCalled()
  expect(await start('1')).toBe(uninstall)
})

it('lets Orca start when the bridge cannot', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  install.mockImplementation(() => {
    throw new Error('no watcher')
  })
  expect(await start('1')).toBeNull()
})
