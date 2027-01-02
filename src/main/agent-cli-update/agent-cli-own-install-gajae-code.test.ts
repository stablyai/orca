import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, win32 } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { REAL_CODEX_CMD } from '../../packages/process-host/src/__fixtures__/windows-cmd-shim-bodies'

const { resolveCliCommandAsync, launchEnv } = vi.hoisted(() => {
  const launchEnv: Record<string, string> = { PATH: '' }
  return { resolveCliCommandAsync: vi.fn(), launchEnv }
})

vi.mock('../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: vi.fn() }) }))
vi.mock('#shared/shell/command-resolution/node-cli-command-async-resolution', () => ({
  resolveCliCommandAsync
}))
vi.mock('../runtime/agent-session/launch/structured-agent-launch-support', () => ({
  resolveHostStructuredAgentLaunchEnvironment: async () => launchEnv
}))
vi.mock('../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => join(tmpdir(), 'orca-profile')
}))
// vi.mock factories run before static imports, so this one loads the spec itself.
vi.mock('../agent-acp/acp-launch-registry', async () => {
  const { GAJAE_CODE_LAUNCH_SPEC } = await import('../gajae-code/gajae-code-acp-launch-spec')
  return {
    acpLaunchSpecFor: (agent: string) => (agent === 'gajae-code' ? GAJAE_CODE_LAUNCH_SPEC : null)
  }
})
// The host's package managers are not part of these cases.
vi.mock('./agent-cli-system-package', () => ({
  systemPackageFor: async () => null,
  invalidateSystemPackages: () => {}
}))

import { findOwnAgentCli } from './agent-cli-own-install'
import { updatePlan } from './agent-cli-update-plan'
import { agentCliUpdateCommand } from './agent-cli-updater-environment'

const MANUAL = 'Update Gajae Code using the package manager and location that installed it.'

let dir: string
beforeAll(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'agent-cli-own-install-gjc-')))
  // A config naming no channel, so the developer's own never applies.
  launchEnv.GJC_CODING_AGENT_DIR = dir
})
afterAll(() => rm(dir, { recursive: true, force: true }))
afterEach(() => {
  delete launchEnv.APPDATA
  delete launchEnv.NPM_CONFIG_PREFIX
})

describe('a GJC .cmd shim on PATH', () => {
  it.each([
    [
      'Roaming',
      (prefix: string) => ({ command: `npm install -g --prefix "${prefix}" gajae-code@latest` })
    ],
    ['Roam%ing', () => ({ message: MANUAL })]
  ])(
    'offers npm for the shim in the Windows npm global prefix under %s',
    async (folder, expected) => {
      const appData = join(dir, folder)
      const prefix = join(appData, 'npm')
      const shim = join(prefix, 'gjc.cmd')
      await mkdir(prefix, { recursive: true })
      await writeFile(
        shim,
        // npm names the interpreter of the bin's shebang, which is Bun for GJC.
        REAL_CODEX_CMD.replaceAll('@openai\\codex\\bin\\codex.js', 'gajae-code\\bin\\gjc.js')
          .replace('%dp0%\\node.exe" (', '%dp0%\\bun.exe" (')
          .replace('_prog=%dp0%\\node.exe', '_prog=%dp0%\\bun.exe')
          .replace('_prog=node', '_prog=bun')
      )
      resolveCliCommandAsync.mockResolvedValue(shim)
      launchEnv.APPDATA = win32.normalize(appData)
      // The update must still target the shim's prefix, not this one.
      launchEnv.NPM_CONFIG_PREFIX = join(dir, 'other-prefix')
      const cli = await findOwnAgentCli('gajae-code', {})
      expect(cli && updatePlan('gajae-code', cli, '0.22.4')).toMatchObject({
        runnable: false,
        ...expected(win32.normalize(prefix))
      })
    }
  )
})

describe('a GJC shim pnpm wrote', () => {
  it('is left to its package manager, since gjc update cannot replace it', async () => {
    const bin = join(dir, 'pnpm')
    const shim = join(bin, 'gjc.cmd')
    const script = '"%~dp0\\..\\global\\v11\\1f2e\\node_modules\\gajae-code\\bin\\gjc.js" %*'
    await mkdir(bin, { recursive: true })
    await writeFile(
      shim,
      [
        '@SETLOCAL',
        '@IF EXIST "%~dp0\\bun.exe" (',
        `  "%~dp0\\bun.exe"  ${script}`,
        ') ELSE (',
        '  @SET PATHEXT=%PATHEXT:;.JS;=;%',
        `  bun  ${script}`,
        ')'
      ].join('\r\n')
    )
    resolveCliCommandAsync.mockResolvedValue(shim)
    const cli = await findOwnAgentCli('gajae-code', {})
    expect(cli && updatePlan('gajae-code', cli, '0.22.4')).toMatchObject({
      runnable: false,
      message: MANUAL
    })
  })
})

describe('a GJC .exe on PATH', () => {
  it.each([
    [
      'install\\global\\node_modules\\gajae-code\\bin\\gjc.js',
      { runnable: false, message: MANUAL }
    ],
    [null, { runnable: true, args: ['update'] }]
  ])('updates itself unless Bun installed it (%s)', async (target, expected) => {
    const program = join(dir, target ? 'bun-win' : 'standalone', 'bin', 'gjc.exe')
    await mkdir(dirname(program), { recursive: true })
    await writeFile(program, '')
    if (target) {
      await writeFile(program.replace('.exe', '.bunx'), Buffer.from(`${target}"\0bun `, 'utf16le'))
    }
    resolveCliCommandAsync.mockResolvedValue(program)
    const cli = await findOwnAgentCli('gajae-code', {})
    expect(cli && updatePlan('gajae-code', cli, '0.22.4')).toMatchObject(expected)
  })
})

describe.skipIf(process.platform === 'win32')('where a GJC updater starts', () => {
  async function link(target: string, at: string): Promise<void> {
    await mkdir(dirname(join(dir, at)), { recursive: true })
    await symlink(target, join(dir, at))
  }
  async function file(at: string): Promise<void> {
    await mkdir(dirname(join(dir, at)), { recursive: true })
    await writeFile(join(dir, at), '', { mode: 0o755 })
  }
  beforeAll(async () => {
    const actual = await vi.importActual<{
      resolveCliCommandAsync: (name: string) => unknown
    }>('#shared/shell/command-resolution/node-cli-command-async-resolution')
    resolveCliCommandAsync.mockImplementation(actual.resolveCliCommandAsync)
    await file('nvm/bin/node')
    await file('nvm/bin/npm')
    await file('bun/bin/bun')
    await file('custom prefix/lib/node_modules/gajae-code/bin/gjc.js')
    await link('../lib/node_modules/gajae-code/bin/gjc.js', 'custom prefix/bin/gjc')
    await file('yarn/global/node_modules/gajae-code/bin/gjc.js')
    await link('../gajae-code/bin/gjc.js', 'yarn/global/node_modules/.bin/gjc')
    await link('../global/node_modules/.bin/gjc', 'yarn/bin/gjc')
    await file('project/node_modules/gajae-code/bin/gjc.js')
    await link('../gajae-code/bin/gjc.js', 'project/node_modules/.bin/gjc')
    await file('bun/install/global/node_modules/@gajae-code/coding-agent/bin/gjc.js')
    await link('../install/global/node_modules/@gajae-code/coding-agent/bin/gjc.js', 'bun/bin/gjc')
    await file('home/.local/bin/gjc')
  })
  afterEach(async () => {
    delete launchEnv.BUN_INSTALL
    delete launchEnv.BUN_INSTALL_BIN
    delete launchEnv.BUN_INSTALL_GLOBAL_DIR
    await rm(join(dir, 'config.yml'), { force: true })
  })

  it('updates the GJC shim selected from a custom prefix using npm from a different prefix', async () => {
    const prefix = join(dir, 'custom prefix')
    launchEnv.PATH = [join(prefix, 'bin'), join(dir, 'nvm/bin'), join(dir, 'home/.local/bin')].join(
      ':'
    )
    launchEnv.NPM_CONFIG_PREFIX = join(dir, 'other-prefix')
    await writeFile(join(dir, 'config.yml'), 'startup:\n  updateChannel: nightly\n')
    const cli = await findOwnAgentCli('gajae-code', {})
    const plan = cli && updatePlan('gajae-code', cli, '0.22.4')
    expect(cli && plan && agentCliUpdateCommand(cli, plan)).toBe(
      `npm install -g --prefix '${prefix}' gajae-code@nightly`
    )
  })

  it.each([
    ['example-wrapper', { message: MANUAL }],
    ['gajae-code', { command: expect.stringMatching(/ gajae-code@latest$/) }]
  ])(
    'updates only the supported top-level owner %s, not the shim’s nested dependency',
    async (owner, expected) => {
      const prefix = `${owner}-prefix`
      const target = `lib/node_modules/${owner}/node_modules/@gajae-code/coding-agent/bin/gjc.js`
      await file(`${prefix}/${target}`)
      await link(`../${target}`, `${prefix}/bin/gjc`)
      launchEnv.PATH = join(dir, prefix, 'bin')
      const cli = await findOwnAgentCli('gajae-code', {})
      expect(cli && updatePlan('gajae-code', cli, '0.22.4')).toMatchObject({
        runnable: false,
        ...expected
      })
    }
  )

  it('updates the GJC shim selected from the same NVM prefix as npm', async () => {
    const prefix = join(dir, 'nvm')
    await file('nvm/lib/node_modules/gajae-code/bin/gjc.js')
    await link('../lib/node_modules/gajae-code/bin/gjc.js', 'nvm/bin/gjc')
    launchEnv.PATH = [join(prefix, 'bin'), join(dir, 'home/.local/bin')].join(':')
    await writeFile(join(dir, 'config.yml'), 'startup:\n  updateChannel: nightly\n')
    const cli = await findOwnAgentCli('gajae-code', {})
    const plan = cli && updatePlan('gajae-code', cli, '0.22.4')
    expect(cli && plan && agentCliUpdateCommand(cli, plan)).toBe(
      `npm install -g --prefix ${prefix} gajae-code@nightly`
    )
  })

  it('binds Bun updates to the selected shim even when the Bun root and both directories name another install', async () => {
    launchEnv.PATH = [join(dir, 'bun/bin'), join(dir, 'home/.local/bin')].join(':')
    launchEnv.BUN_INSTALL = join(dir, 'other-bun')
    launchEnv.BUN_INSTALL_BIN = join(dir, 'other-bun/bin')
    launchEnv.BUN_INSTALL_GLOBAL_DIR = join(dir, 'other-bun/install/global')
    await writeFile(join(dir, 'config.yml'), 'startup:\n  updateChannel: nightly\n')
    const cli = await findOwnAgentCli('gajae-code', {})
    const plan = cli && updatePlan('gajae-code', cli, '0.22.4')
    expect(cli && plan && agentCliUpdateCommand(cli, plan)).toBe(
      `BUN_INSTALL_GLOBAL_DIR=${dir}/bun/install/global BUN_INSTALL_BIN=${dir}/bun/bin bun add -g @gajae-code/coding-agent@nightly`
    )
  })

  it.each(['yarn/bin', 'project/node_modules/.bin'])(
    'offers manual guidance for GJC from %s without installing a second copy',
    async (bin) => {
      launchEnv.PATH = join(dir, bin)
      const cli = await findOwnAgentCli('gajae-code', {})
      expect(cli && updatePlan('gajae-code', cli, '0.22.4')).toMatchObject({
        runnable: false,
        message: MANUAL
      })
    }
  )
})
