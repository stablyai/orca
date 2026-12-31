import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

const disk = vi.hoisted(() => ({ full: false, staged: () => {} }))

// A full disk: the file is opened (an in-place write truncates it), a few bytes land, the rest fails.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const failAfter = async (landed: Promise<void>): Promise<never> => {
    await landed
    throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
  }
  const writeFile: typeof actual.writeFile = (path, data, options) =>
    disk.full
      ? failAfter(actual.writeFile(path, String(data).slice(0, 10), options))
      : actual.writeFile(path, data, options)
  const open: typeof actual.open = async (...args) => {
    const handle = await actual.open(...args)
    disk.staged()
    if (disk.full) {
      const write = handle.writeFile.bind(handle)
      handle.writeFile = (data: unknown) => failAfter(write(String(data).slice(0, 10)))
    }
    return handle
  }
  return { ...actual, writeFile, open }
})

import { findPluginHookFiles, removePluginHookFiles } from './opencode-pi-plugin-hook-files'

const dirs: string[] = []

afterEach(() => {
  disk.staged = () => {}
  disk.full = false
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function seedTuiPlugin(): { dir: string; entry: string; href: string } {
  const dir = mkdtempSync(join(tmpdir(), 'orca-opencode-hook-files-'))
  dirs.push(dir)
  const entry = join(dir, 'plugins', 'orca-opencode-status-tui', 'tui.js')
  mkdirSync(join(dir, 'plugins', 'orca-opencode-status-tui'), { recursive: true })
  writeFileSync(entry, 'process.env.ORCA_AGENT_HOOK_PORT\n')
  return { dir, entry, href: pathToFileURL(entry).href }
}

function seedPiExtension(agentDir: string, file: string, managed = true): string {
  const target = join(agentDir, 'extensions', file)
  mkdirSync(join(agentDir, 'extensions'), { recursive: true })
  writeFileSync(
    target,
    managed ? '// @orca-managed-pi-extension\nexport default {}\n' : 'export default {}\n'
  )
  return target
}

const removeOpenCodePlugin = (dir: string) =>
  removePluginHookFiles({ homeDir: dir, openCodeConfigDir: dir, env: {}, agents: ['opencode'] })

describe('removePluginHookFiles', () => {
  it.each(['plugin', 'config'])(
    'keeps a replacement %s made while staging the TUI edit',
    async (target) => {
      const { dir, entry, href } = seedTuiPlugin()
      const config = join(dir, 'tui.json')
      writeFileSync(config, JSON.stringify({ plugin: [href] }))
      const path = target === 'plugin' ? entry : config
      disk.staged = () => writeFileSync(path, 'mine')
      await removeOpenCodePlugin(dir)
      expect(readFileSync(path, 'utf8')).toBe('mine')
      expect(existsSync(entry)).toBe(true)
    }
  )
  it('keeps the TUI plugin when its config cannot be read', async () => {
    const { dir, entry } = seedTuiPlugin()
    mkdirSync(join(dir, 'tui.json'))
    expect((await removeOpenCodePlugin(dir))[0].error).toBeTruthy()
    expect(existsSync(entry)).toBe(true)
  })
  it.each(['shared', 'linked'])('protects the last enabled agent in a %s home', async (mode) => {
    const { dir } = seedTuiPlugin()
    const pi = join(dir, '.pi', 'agent')
    const file = seedPiExtension(pi, 'orca-agent-status.ts')
    const env: NodeJS.ProcessEnv = {}
    if (mode === 'shared') {
      env.PI_CODING_AGENT_DIR = pi
    } else {
      mkdirSync(join(dir, '.omp'))
      symlinkSync(pi, join(dir, '.omp', 'agent'), 'junction')
    }
    const off = (agent: string, disabledTuiAgents: ('pi' | 'omp')[]) =>
      removePluginHookFiles({
        homeDir: dir,
        env,
        agents: [agent],
        launchSettings: { disabledTuiAgents }
      })
    await off('pi', ['pi'])
    expect(existsSync(file)).toBe(true)
    await off('omp', ['pi', 'omp'])
    expect(existsSync(file)).toBe(false)
  })

  it('keeps tui.jsonc whole and tui.js for a retry when the rewrite hits a full disk', async () => {
    const { dir, entry, href } = seedTuiPlugin()
    const configPath = join(dir, 'tui.jsonc')
    const original = `{\n  // mine\n  "plugin": ["x", "${href}"]\n}\n`
    writeFileSync(configPath, original)
    disk.full = true

    const [removal] = await removeOpenCodePlugin(dir)

    expect(removal.error).toBe('ENOSPC: no space left on device, write')
    expect(readFileSync(configPath, 'utf8')).toBe(original)
    expect(readdirSync(dir).sort()).toEqual(['plugins', 'tui.jsonc'])
    expect(readFileSync(entry, 'utf8')).toBe('process.env.ORCA_AGENT_HOOK_PORT\n')
  })

  it('finds and removes managed Pi, OMP, Prime Agent, and OpenCode files across env and launchSettings while preserving unmarked user files', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-relocated-hook-files-'))
    dirs.push(root)
    const homeDir = join(root, 'home')
    const customPiDir = join(root, 'custom-pi-agent')
    const customPrimeDir = join(root, 'custom-prime-agent')
    const customOmpDir = join(homeDir, '.omp-custom', 'agent')
    const pinnedOmpDir = join(root, 'omp-pinned')
    const customXdg = join(root, 'xdg')

    const managedPi = seedPiExtension(customPiDir, 'orca-agent-status.ts', true)
    const userPi = seedPiExtension(customPiDir, 'orca-titlebar-spinner.ts', false)
    const managedPrime = seedPiExtension(customPrimeDir, 'orca-agent-status.ts', true)
    const managedOmp = seedPiExtension(customOmpDir, 'orca-agent-status.ts', true)
    const pinnedOmp = seedPiExtension(pinnedOmpDir, 'orca-agent-status.ts', true)
    const openCodePlugin = join(customXdg, 'opencode', 'plugins', 'orca-opencode-status.js')
    mkdirSync(join(customXdg, 'opencode', 'plugins'), { recursive: true })
    writeFileSync(openCodePlugin, 'process.env.ORCA_AGENT_HOOK_PORT\n')

    const env = {
      PI_CODING_AGENT_DIR: customPiDir,
      PRIME_AGENT_CODING_AGENT_DIR: customPrimeDir,
      PI_CONFIG_DIR: '.omp-custom',
      XDG_CONFIG_HOME: customXdg
    }
    const launchSettings = {
      agentDefaultEnv: { omp: { PI_CODING_AGENT_DIR: pinnedOmpDir } }
    }

    const found = await findPluginHookFiles({ homeDir, env, launchSettings })
    expect(found).toEqual([
      { agent: 'opencode', paths: [openCodePlugin] },
      { agent: 'pi', paths: [managedPi] },
      { agent: 'omp', paths: [pinnedOmp, managedOmp] },
      { agent: 'prime-agent', paths: [managedPrime] }
    ])

    const removals = await removePluginHookFiles({ homeDir, env, launchSettings })
    expect(removals).toEqual([
      { agent: 'opencode', paths: [openCodePlugin], error: null },
      { agent: 'pi', paths: [managedPi], error: null },
      { agent: 'omp', paths: [pinnedOmp, managedOmp], error: null },
      { agent: 'prime-agent', paths: [managedPrime], error: null }
    ])
    expect(existsSync(openCodePlugin)).toBe(false)
    expect(existsSync(managedPi)).toBe(false)
    expect(existsSync(pinnedOmp)).toBe(false)
    expect(existsSync(managedOmp)).toBe(false)
    expect(existsSync(managedPrime)).toBe(false)
    expect(existsSync(userPi)).toBe(true)
  })

  it('rejects relative, NUL-byte, and traversal env overrides without touching files there', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-invalid-env-hook-files-'))
    dirs.push(root)
    const homeDir = join(root, 'home')
    const defaultPiFile = seedPiExtension(join(homeDir, '.pi', 'agent'), 'orca-agent-status.ts')
    const relativeTargetDir = join(root, 'relative-pi-target')
    const relativeTargetFile = seedPiExtension(relativeTargetDir, 'orca-agent-status.ts')
    const escapedFile = seedPiExtension(join(root, 'outside', 'agent'), 'orca-agent-status.ts')
    const relativeOverride = relative(process.cwd(), relativeTargetDir)
    const env = {
      // Cross-drive Windows runners (D: cwd vs C: tmpdir) return an absolute path from relative().
      PI_CODING_AGENT_DIR: isAbsolute(relativeOverride) ? 'relative/pi-agent' : relativeOverride,
      PRIME_AGENT_CODING_AGENT_DIR: '/bad\0/prime-agent',
      PI_CONFIG_DIR: '../outside'
    }

    const removals = await removePluginHookFiles({ homeDir, openCodeConfigDir: root, env })
    expect(removals).toEqual([{ agent: 'pi', paths: [defaultPiFile], error: null }])
    expect(existsSync(defaultPiFile)).toBe(false)
    expect(existsSync(relativeTargetFile)).toBe(true)
    expect(existsSync(escapedFile)).toBe(true)
  })
})

it('unregisters a deleted OpenCode plugin without touching other registrations', async () => {
  const { dir, entry, href } = seedTuiPlugin()
  rmSync(entry)
  const config = join(dir, 'tui.json')
  writeFileSync(config, JSON.stringify({ plugin: [href, 'mine'] }))
  await removeOpenCodePlugin(dir)
  expect(JSON.parse(readFileSync(config, 'utf8')).plugin).toEqual(['mine'])
})
