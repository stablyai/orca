import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as GateModule from '../../../wsl/discovery/wsl-background-distro-gate'
import type * as RegistrationModule from '../../../wsl/discovery/wsl-distro-registration-check'
import type * as NormalizationModule from '../../../persistence/restoring-sessions/floating-workspace-normalization'

const wsl = vi.hoisted(() => ({ uninstalled: false }))
vi.mock('../../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof GateModule>()),
  readWslDistroRunningState: async () => 'stopped'
}))
vi.mock('../../../wsl/discovery/wsl-distro-registration-check', async (importOriginal) => ({
  ...(await importOriginal<typeof RegistrationModule>()),
  isWslDistroKnownUnregistered: async () => wsl.uninstalled
}))
// Off Windows, the share would resolve against the home folder.
vi.mock(
  '../../../persistence/restoring-sessions/floating-workspace-normalization',
  async (importOriginal) => ({
    ...(await importOriginal<typeof NormalizationModule>()),
    resolveFloatingWorkspacePath: (input: string) => input
  })
)

import { setAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { floatingCreateCwd } from '../../../workspaces/paths/floating-workspace-directory'
import { assertMobileTerminalShellSupported } from './mobile-terminal-shell-refusal'
import { TerminalWorkspaceTargets } from './terminal-workspace-targets'

const platform = process.platform
const share = '\\\\wsl.localhost\\GoneFolder\\home\\me\\float'
const settings = { floatingTerminalCwd: share, floatingTerminalTrustedCwds: [share] }
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a floating scope reads only the settings.
const targets = new TerminalWorkspaceTargets({
  getStore: () => ({ getSettings: () => settings })
} as never)
let userData = ''

beforeEach(() => {
  userData = realpathSync(mkdtempSync(join(tmpdir(), 'orca-floating-')))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only paths are read.
  setAppEnvironment({ getPath: () => userData } as never)
  Object.defineProperty(process, 'platform', { value: 'win32' })
  wsl.uninstalled = false
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  rmSync(userData, { recursive: true, force: true })
})

const scope = (wslUserAct: boolean) =>
  targets.scopeOf(`id:${FLOATING_TERMINAL_WORKTREE_ID}`, undefined, { wslUserAct })

it('opens a new floating terminal in the default folder when the one in WSL is gone', async () => {
  const workspace = await scope(true)
  const cwd = floatingCreateCwd({ getSettings: () => settings }, workspace, share)
  expect([workspace.path, cwd]).toEqual(Array(2).fill(join(userData, 'floating-workspace')))
  expect(() =>
    assertMobileTerminalShellSupported(null, workspace, 'powershell.exe', cwd)
  ).not.toThrow()
})

it('takes the folder as saved without a user act, unless its distro is uninstalled', async () => {
  expect((await scope(false)).path).toBe(share)
  wsl.uninstalled = true
  expect((await scope(false)).path).toBe(join(userData, 'floating-workspace'))
})
