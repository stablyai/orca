import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

const disk = vi.hoisted(() => ({ full: false }))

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
const BOM = String.fromCharCode(0xfeff)

afterEach(() => {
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
  removePluginHookFiles({ homeDir: dir, openCodeConfigDir: dir, agents: ['opencode'] })

async function expectTuiEntryRemoved(bom: string, list: string, expected: string): Promise<void> {
  const { dir, href } = seedTuiPlugin()
  const configPath = join(dir, 'tui.jsonc')
  const wrap = (body: string): string =>
    `{\n  "plugin": ${body.replaceAll('"H"', `"${href}"`)}\n}\n`
  writeFileSync(configPath, bom + wrap(list))

  await removeOpenCodePlugin(dir)

  expect(readFileSync(configPath, 'utf8')).toBe(bom + wrap(expected))
}

describe('removePluginHookFiles', () => {
  it.each([
    [
      'keeps the comments around it',
      '[\n    // pinned\n    "a",\n    "H",\n    // "b"\n  ]',
      '[\n    // pinned\n    "a",\n    // "b"\n  ]'
    ],
    [
      'keeps comments around the only entry',
      '[\n    // a\n    "H"\n    // b\n  ]',
      '[\n    // a\n    // b\n  ]'
    ],
    [
      'keeps a comment before the last entry',
      '[\n    "x",\n    // a\n    "H"\n  ]',
      '[\n    "x"\n    // a\n  ]'
    ],
    [
      'keeps a same-line comment',
      '[\n    "x",\n    "H", // a\n    "y"\n  ]',
      '[\n    "x",\n    // a\n    "y"\n  ]'
    ],
    [
      'keeps a comment before its comma',
      '[\n    "x",\n    "H" /* a */,\n    "y"\n  ]',
      '[\n    "x",\n    /* a */\n    "y"\n  ]'
    ],
    ['removes every copy', '[\n    "H",\n    "x",\n    "H",\n  ]', '[\n    "x",\n  ]'],
    ['edits a one-line list', '["x", "H", "y"]', '["x", "y"]'],
    ['edits the end of a one-line list', '["x", "H"]', '["x"]']
  ])('drops the OpenCode TUI entry from tui.jsonc and %s', async (_name, list, expected) => {
    await expectTuiEntryRemoved('', list, expected)
  })

  it('drops a dangling TUI entry from a tui.jsonc an editor saved with a UTF-8 BOM', async () => {
    await expectTuiEntryRemoved(BOM, '[\n    "x",\n    "H"\n  ]', '[\n    "x"\n  ]')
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

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'reports an unreadable plugin file as an error and leaves it in place',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-opencode-hook-files-'))
      dirs.push(dir)
      const entry = join(dir, 'plugins', 'orca-opencode-status.js')
      mkdirSync(join(dir, 'plugins'), { recursive: true })
      writeFileSync(entry, 'process.env.ORCA_AGENT_HOOK_PORT\n')
      chmodSync(entry, 0o000)
      try {
        const [removal] = await removeOpenCodePlugin(dir)

        expect(removal.agent).toBe('opencode')
        expect(removal.error).toMatch(/EACCES|permission denied/i)
        expect(existsSync(entry)).toBe(true)
      } finally {
        chmodSync(entry, 0o644)
      }
    }
  )

  it('isolates a directory candidate from other agents in discovery and removal', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-opencode-hook-files-'))
    dirs.push(dir)
    const candidateDir = join(dir, 'plugins', 'orca-opencode-status.js')
    mkdirSync(candidateDir, { recursive: true })
    const piEntry = join(dir, '.pi', 'agent', 'extensions', 'orca-titlebar-spinner.ts')
    mkdirSync(join(dir, '.pi', 'agent', 'extensions'), { recursive: true })
    writeFileSync(piEntry, '// @orca-managed-pi-extension\n')

    const found = await findPluginHookFiles({ homeDir: dir, openCodeConfigDir: dir })
    const foundOpenCode = found.find((entry) => entry.agent === 'opencode')
    const foundPi = found.find((entry) => entry.agent === 'pi')
    expect(foundOpenCode?.error).toEqual(expect.any(String))
    expect(foundOpenCode?.paths).toContain(candidateDir)
    expect(foundPi?.error).toBeUndefined()
    expect(foundPi?.paths).toEqual([piEntry])

    const removals = await removePluginHookFiles({ homeDir: dir, openCodeConfigDir: dir })
    const openCode = removals.find((entry) => entry.agent === 'opencode')
    const pi = removals.find((entry) => entry.agent === 'pi')
    expect(openCode?.error).toEqual(expect.any(String))
    expect(existsSync(candidateDir)).toBe(true)
    expect(pi?.error).toBeNull()
    expect(existsSync(piEntry)).toBe(false)
  })

  it('keeps tui.js and reports an error when tui.jsonc is malformed', async () => {
    const { dir, entry } = seedTuiPlugin()
    writeFileSync(join(dir, 'tui.jsonc'), '{ "plugin": [')

    const [removal] = await removeOpenCodePlugin(dir)

    expect(removal.error).toMatch(/Could not parse/)
    expect(existsSync(entry)).toBe(true)
  })

  it('keeps tui.js and reports an error when the plugin entry is not a list', async () => {
    const { dir, entry } = seedTuiPlugin()
    const configPath = join(dir, 'tui.jsonc')
    const original = '{"plugin": "orca-opencode-status-tui"}\n'
    writeFileSync(configPath, original)

    const [removal] = await removeOpenCodePlugin(dir)

    expect(removal.error).toMatch(/plugin list/)
    expect(readFileSync(configPath, 'utf8')).toBe(original)
    expect(existsSync(entry)).toBe(true)
  })

  it.skipIf(process.platform === 'win32')(
    'updates a dotfile-managed tui.jsonc through its symlink and keeps its mode',
    async () => {
      const { dir, href } = seedTuiPlugin()
      const realPath = join(dir, 'dotfiles-tui.jsonc')
      writeFileSync(realPath, `{\n  "plugin": ["x", "${href}"]\n}\n`)
      chmodSync(realPath, 0o660)
      const configPath = join(dir, 'tui.jsonc')
      symlinkSync(realPath, configPath)

      await removeOpenCodePlugin(dir)

      expect(lstatSync(configPath).isSymbolicLink()).toBe(true)
      expect(readFileSync(realPath, 'utf8')).toBe('{\n  "plugin": ["x"]\n}\n')
      expect(statSync(realPath).mode & 0o777).toBe(0o660)
    }
  )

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

  it.skipIf(process.platform === 'win32')(
    'discovers and removes relocated extensions exported only in shell startup files',
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'orca-rc-hook-files-'))
      dirs.push(root)
      const homeDir = join(root, 'home')
      mkdirSync(homeDir, { recursive: true })
      const rcPiDir = join(homeDir, 'rc-pi')
      const rcPrimeDir = join(homeDir, 'rc-prime')
      const rcOmpDir = join(homeDir, '.omp-rc', 'agent')
      const rcXdgDir = join(homeDir, 'rc-xdg')
      writeFileSync(
        join(homeDir, '.zshrc'),
        `${[
          'export PI_CODING_AGENT_DIR="$HOME/rc-pi"',
          'export PRIME_AGENT_CODING_AGENT_DIR="$HOME/rc-prime"',
          'export PI_CONFIG_DIR=".omp-rc"',
          'export XDG_CONFIG_HOME="$HOME/rc-xdg"'
        ].join('\n')}\n`
      )

      const piFile = seedPiExtension(rcPiDir, 'orca-agent-status.ts', true)
      const primeFile = seedPiExtension(rcPrimeDir, 'orca-agent-status.ts', true)
      const ompFile = seedPiExtension(rcOmpDir, 'orca-agent-status.ts', true)
      const openCodeFile = join(rcXdgDir, 'opencode', 'plugins', 'orca-opencode-status.js')
      mkdirSync(join(rcXdgDir, 'opencode', 'plugins'), { recursive: true })
      writeFileSync(openCodeFile, 'process.env.ORCA_AGENT_HOOK_PORT\n')

      const env = { HOME: homeDir, SHELL: '/bin/zsh' }
      expect(await findPluginHookFiles({ homeDir, env })).toEqual([
        { agent: 'opencode', paths: [openCodeFile] },
        { agent: 'pi', paths: [piFile] },
        { agent: 'omp', paths: [ompFile] },
        { agent: 'prime-agent', paths: [primeFile] }
      ])
      expect(await removePluginHookFiles({ homeDir, env })).toEqual([
        { agent: 'opencode', paths: [openCodeFile], error: null },
        { agent: 'pi', paths: [piFile], error: null },
        { agent: 'omp', paths: [ompFile], error: null },
        { agent: 'prime-agent', paths: [primeFile], error: null }
      ])
      expect(existsSync(openCodeFile)).toBe(false)
      expect(existsSync(piFile)).toBe(false)
      expect(existsSync(ompFile)).toBe(false)
      expect(existsSync(primeFile)).toBe(false)

      // Bash login files (.bash_profile and .profile) are both collected so neither real Bash nor
      // readShellStartupEnvVar installs are orphaned, and PI_CONFIG_DIR='.' resolves to ~/agent.
      const profileBashPi = join(homeDir, 'bash-profile-pi')
      const dotProfileBashPi = join(homeDir, 'dot-profile-pi')
      const profileBashFile = seedPiExtension(profileBashPi, 'orca-agent-status.ts', true)
      const dotProfileBashFile = seedPiExtension(dotProfileBashPi, 'orca-agent-status.ts', true)
      const dotOmpFile = seedPiExtension(join(homeDir, 'agent'), 'orca-agent-status.ts', true)
      writeFileSync(
        join(homeDir, '.bash_profile'),
        'export PI_CODING_AGENT_DIR="$HOME/bash-profile-pi"\nexport PI_CONFIG_DIR="."\n'
      )
      writeFileSync(
        join(homeDir, '.profile'),
        'export PI_CODING_AGENT_DIR="$HOME/dot-profile-pi"\n'
      )
      const bashEnv = { HOME: homeDir, SHELL: '/bin/bash' }
      expect(
        await removePluginHookFiles({ homeDir, openCodeConfigDir: root, env: bashEnv })
      ).toEqual([
        { agent: 'pi', paths: [profileBashFile, dotProfileBashFile], error: null },
        { agent: 'omp', paths: [dotOmpFile], error: null }
      ])
      expect(existsSync(profileBashFile)).toBe(false)
      expect(existsSync(dotProfileBashFile)).toBe(false)
      expect(existsSync(dotOmpFile)).toBe(false)
    }
  )

  it('deduplicates overlapping env dirs and shared relocated targets so removal never double-unlinks', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-dedupe-hook-files-'))
    dirs.push(root)
    const homeDir = join(root, 'home')
    const defaultOmpDir = join(homeDir, '.omp', 'agent')
    const ompFile = seedPiExtension(defaultOmpDir, 'orca-agent-status.ts', true)

    const envDefaultOverlap = { PI_CODING_AGENT_DIR: defaultOmpDir }
    expect(
      await findPluginHookFiles({ homeDir, openCodeConfigDir: root, env: envDefaultOverlap })
    ).toEqual([{ agent: 'omp', paths: [ompFile] }])
    expect(
      await removePluginHookFiles({ homeDir, openCodeConfigDir: root, env: envDefaultOverlap })
    ).toEqual([{ agent: 'omp', paths: [ompFile], error: null }])
    expect(existsSync(ompFile)).toBe(false)

    const sharedRelocated = join(root, 'shared-agent')
    const sharedFile = seedPiExtension(sharedRelocated, 'orca-agent-status.ts', true)
    const envShared = {
      PI_CODING_AGENT_DIR: sharedRelocated,
      PRIME_AGENT_CODING_AGENT_DIR: sharedRelocated
    }
    expect(await findPluginHookFiles({ homeDir, openCodeConfigDir: root, env: envShared })).toEqual(
      [{ agent: 'pi', paths: [sharedFile] }]
    )
    expect(
      await removePluginHookFiles({ homeDir, openCodeConfigDir: root, env: envShared })
    ).toEqual([{ agent: 'pi', paths: [sharedFile], error: null }])
    expect(existsSync(sharedFile)).toBe(false)
  })

  it.skipIf(process.platform === 'win32')(
    'deduplicates symlinked agent dirs so removal does not fail with ENOENT',
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'orca-symlink-hook-files-'))
      dirs.push(root)
      const homeDir = join(root, 'home')
      const defaultPiDir = join(homeDir, '.pi', 'agent')
      const managedFile = seedPiExtension(defaultPiDir, 'orca-agent-status.ts', true)
      const aliasDir = join(root, 'pi-alias')
      symlinkSync(defaultPiDir, aliasDir)

      const env = { PI_CODING_AGENT_DIR: aliasDir }
      expect(await findPluginHookFiles({ homeDir, openCodeConfigDir: root, env })).toEqual([
        { agent: 'pi', paths: [managedFile] }
      ])
      expect(await removePluginHookFiles({ homeDir, openCodeConfigDir: root, env })).toEqual([
        { agent: 'pi', paths: [managedFile], error: null }
      ])
      expect(existsSync(managedFile)).toBe(false)

      // Symlinked OpenCode config dir: tui.json registered under the alias href is still unregistered.
      const realXdg = join(root, 'dotfiles-config')
      const realTui = join(realXdg, 'opencode', 'plugins', 'orca-opencode-status-tui', 'tui.js')
      mkdirSync(join(realXdg, 'opencode', 'plugins', 'orca-opencode-status-tui'), {
        recursive: true
      })
      writeFileSync(realTui, 'process.env.ORCA_AGENT_HOOK_PORT\n')
      symlinkSync(realXdg, join(homeDir, '.config'))
      const tuiConfig = join(realXdg, 'opencode', 'tui.json')
      writeFileSync(tuiConfig, `{\n  "plugin": ["x", "${pathToFileURL(realTui).href}"]\n}\n`)
      const openCodeRemovals = await removePluginHookFiles({
        homeDir,
        env: { HOME: homeDir, SHELL: '/bin/zsh' },
        launchSettings: { agentDefaultEnv: { opencode: { XDG_CONFIG_HOME: realXdg } } }
      })
      expect(openCodeRemovals).toEqual([
        {
          agent: 'opencode',
          paths: [
            join(homeDir, '.config', 'opencode', 'plugins', 'orca-opencode-status-tui', 'tui.js')
          ],
          error: null
        }
      ])
      expect(readFileSync(tuiConfig, 'utf8')).toBe('{\n  "plugin": ["x"]\n}\n')
    }
  )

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
