import { readFile, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import type { GitStatusEntry } from '../../../../shared/git/status/git-status-types'
import * as windowsGitEnvironment from '../../command-runner/host-routing/windows-host-git-environment'
import * as capture from '../../command-runner/process-capture/exec-file-capture'
import { attachLineStats } from '../status/status-line-stats'
import { readStampedGitConfig } from './stamped-git-config'

import {
  configRecord,
  include,
  observeGit,
  settleWrites,
  registerGitConfigFixture
} from './stamped-git-config.test-fixture'

let root: string
let repoA: string
let repoB: string

const getFixture = registerGitConfigFixture()
beforeEach(() => {
  ;({ root, repoA, repoB } = getFixture())
})

async function lineStats(repo: string): Promise<GitStatusEntry> {
  const entry: GitStatusEntry = { path: 'file.txt', status: 'modified', area: 'unstaged' }
  await attachLineStats(repo, [entry])
  return entry
}

it('keeps a repository include out of an unrelated Source Control read', async () => {
  const localConfig = join(root, 'a-include')
  const attributes = join(root, 'binary-attributes')
  await writeFile(localConfig, '[core]\n\tuntrackedCache = true\n')
  await writeFile(attributes, 'file.txt -diff\n')
  include(repoA, localConfig)
  for (const repo of [repoA, repoB]) {
    await writeFile(join(repo, 'file.txt'), 'after\n')
  }
  settleWrites()
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', undefined)
  observeGit()
  expect((await readStampedGitConfig(repoA, {}))?.files).toContain(localConfig)
  // Seed the unrelated repository after A has first seen its include.
  const cold = await readStampedGitConfig(repoB, {})
  expect(cold).not.toBeNull()
  expect(cold?.files).not.toContain(localConfig)

  expect(await lineStats(repoA)).toMatchObject({ added: 1, removed: 1 })
  expect(await lineStats(repoB)).toMatchObject({ added: 1, removed: 1 })
  expect(await lineStats(repoB)).toMatchObject({ added: 1, removed: 1 })
  await writeFile(localConfig, `[core]\n\tattributesFile = ${attributes.replaceAll('\\', '/')}\n`)
  settleWrites()
  expect((await lineStats(repoA)).added).toBeUndefined()
  expect(await lineStats(repoB)).toMatchObject({ added: 1, removed: 1 })
  expect(await readStampedGitConfig(repoB, {})).toBe(cold)
})

it('keeps the captured PATH through delayed Windows Git readiness and isolates config caches', async () => {
  const pathA = process.env.PATH!
  const pathB = [repoB, pathA].join(delimiter)
  const systemFileB = join(root, 'system-for-path-b')
  await writeFile(systemFileB, '')
  settleWrites()
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', undefined)

  const platform = process.platform
  if (platform !== 'win32') {
    vi.stubEnv('Path', undefined)
    const prepare = windowsGitEnvironment.prepareWindowsHostGitEnvironment
    vi.spyOn(windowsGitEnvironment, 'prepareWindowsHostGitEnvironment').mockImplementation(
      (...args) => {
        // Model Windows readiness while keeping real host paths for repository stamps.
        Object.defineProperty(process, 'platform', { value: 'win32' })
        try {
          return prepare(...args)
        } finally {
          Object.defineProperty(process, 'platform', { value: platform })
        }
      }
    )
  }

  const { promise: waiting, resolve: markWaiting } = Promise.withResolvers<void>()
  const { promise: readiness, resolve: releaseReadiness } = Promise.withResolvers<void>()
  const { promise: spawned, resolve: markSpawned } = Promise.withResolvers<void>()
  const { promise: output, resolve: releaseOutput } = Promise.withResolvers<void>()
  windowsGitEnvironment.configureWindowsHostGitEnvironmentReadiness(() => {
    markWaiting()
    return readiness
  })

  const spawnPaths: (string | undefined)[] = []
  vi.spyOn(capture, 'execFileCapture').mockImplementation(async (_binary, args, options) => {
    const path = options.env?.Path ?? options.env?.PATH
    spawnPaths.push(path)
    markSpawned()
    await output
    options.onChildTerminated?.()
    const fromB = path === pathB
    const local = configRecord(
      args,
      'local',
      '.git/config',
      `status.showuntrackedfiles\n${fromB ? 'all' : 'normal'}`
    )
    const system = fromB
      ? configRecord(args, 'system', systemFileB, 'core.untrackedcache\ntrue')
      : ''
    return { stdout: system + local, stderr: '' }
  })

  const read = readStampedGitConfig(repoA, {})
  try {
    expect(await Promise.race([waiting.then(() => true), read.then(() => false)])).toBe(true)
    vi.stubEnv('PATH', pathB)
    releaseReadiness()
    expect(await Promise.race([spawned.then(() => true), read.then(() => false)])).toBe(true)
    vi.stubEnv('PATH', pathA)
    releaseOutput()

    const configA = await read
    expect(spawnPaths).toEqual([pathA])
    expect(configA?.values.get('status.showuntrackedfiles')).toBe('normal')
    expect(await readStampedGitConfig(repoA, {})).toBe(configA)
    expect(spawnPaths).toEqual([pathA])

    vi.stubEnv('PATH', pathB)
    const configB = await readStampedGitConfig(repoA, {})
    expect(configB?.values.get('status.showuntrackedfiles')).toBe('all')
    expect(configB?.files).toContain(systemFileB)

    vi.stubEnv('PATH', pathA)
    expect(await readStampedGitConfig(repoA, {})).toBe(configA)
    const unrelated = await readStampedGitConfig(repoB, {})
    expect(unrelated?.values.get('status.showuntrackedfiles')).toBe('normal')
    expect(unrelated?.files).not.toContain(systemFileB)
    expect(spawnPaths).toEqual([pathA, pathB, pathA])
  } finally {
    releaseReadiness()
    releaseOutput()
    windowsGitEnvironment.configureWindowsHostGitEnvironmentReadiness(null)
    await read
  }
})

it('pre-stamps a true system origin across repositories and invalidates both when it changes', async () => {
  const systemFile = join(root, 'system')
  await writeFile(systemFile, 'normal')
  // The same file may be read later at another scope. That must not erase its system provenance.
  const dualScopeFile = join(root, 'dual-scope')
  const ambiguousFile = join(root, 'unknown')
  await writeFile(dualScopeFile, '[core]\n\tuntrackedCache = true\n')
  await writeFile(ambiguousFile, '')
  include(repoA, dualScopeFile)
  const globalFile = join(root, 'global')
  await writeFile(globalFile, '[includeIf "gitdir:nonmatching"]\n\tpath = dual-scope\n')
  settleWrites()
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', 'false')
  observeGit(async (args, options, read) => {
    const result = await read()
    const mode = await readFile(systemFile, 'utf8')
    return {
      ...result,
      stdout:
        configRecord(args, 'system', systemFile, `status.showuntrackedfiles\n${mode}`) +
        configRecord(args, 'system', dualScopeFile, 'core.untrackedcache\ntrue') +
        (options.cwd === repoA
          ? configRecord(args, 'unknown', ambiguousFile, 'core.untrackedcache\ntrue')
          : '') +
        result.stdout
    }
  })
  const mode = async (repo: string) =>
    (await readStampedGitConfig(repo, {}))?.values.get('status.showuntrackedfiles')
  expect(await mode(repoA)).toBe('normal')
  expect(await mode(repoA)).toBe('normal')
  const cold = await readStampedGitConfig(repoB, {})
  const warm = await readStampedGitConfig(repoB, {})
  expect(warm).toBe(cold)
  expect(warm?.files).toEqual(expect.arrayContaining([systemFile, dualScopeFile]))
  expect(warm?.files).not.toContain(ambiguousFile)
  await writeFile(systemFile, 'all')
  settleWrites()
  expect(await mode(repoA)).toBe('all')
  expect(await mode(repoB)).toBe('all')
})

it('contains system conditional descendants to the repository', async () => {
  const system = join(root, 'system')
  const nested = join(root, 'nested')
  const leaf = join(root, 'leaf')
  for (const file of [system, nested, leaf]) {
    await writeFile(file, '')
  }
  settleWrites()
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', undefined)
  observeGit(async (args, options, read) => {
    const result = await read()
    return options.cwd === repoA
      ? {
          ...result,
          stdout:
            configRecord(args, 'system', system, 'includeif.gitdir:fixture.path\nnested') +
            configRecord(args, 'system', nested, 'include.path\nleaf') +
            configRecord(args, 'system', leaf, 'status.showuntrackedfiles\nall') +
            result.stdout
        }
      : result
  })
  expect((await readStampedGitConfig(repoA, {}))?.files).toEqual(
    expect.arrayContaining([system, nested, leaf])
  )
  const cold = await readStampedGitConfig(repoB, {})
  expect(cold).not.toBeNull()
  for (const file of [system, nested, leaf]) {
    expect(cold?.files).not.toContain(file)
  }
})

it('honors false NOSYSTEM and distinguishes an empty system override from an unset one', async () => {
  const systemFile = join(root, 'explicit-system')
  await writeFile(systemFile, '[status]\n\tshowUntrackedFiles = all\n')
  settleWrites()
  vi.stubEnv('GIT_CONFIG_SYSTEM', systemFile)
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '0')
  const mode = async () =>
    (await readStampedGitConfig(repoA, {}))?.values.get('status.showuntrackedfiles')
  expect(await mode()).toBe('all')
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', 'yes')
  expect(await readStampedGitConfig(repoA, {})).not.toBeNull()
  expect(await mode()).toBeUndefined()
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '2g')
  expect(await readStampedGitConfig(repoA, {})).toBeNull()
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', 'false')
  expect(await mode()).toBe('all')
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  vi.stubEnv('GIT_CONFIG_SYSTEM', '')
  const empty = await readStampedGitConfig(repoA, {})
  vi.stubEnv('GIT_CONFIG_SYSTEM', undefined)
  const unset = await readStampedGitConfig(repoA, {})
  expect(empty).not.toBeNull()
  expect(unset).not.toBeNull()
  expect(unset).not.toBe(empty)

  const relativeSystem = join(repoA, 'relative-system')
  await writeFile(relativeSystem, '[status]\n\tshowUntrackedFiles = all\n')
  settleWrites()
  vi.stubEnv('GIT_CONFIG_SYSTEM', 'relative-system')
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', 'off')
  expect(await mode()).toBe('all')
  expect((await readStampedGitConfig(repoB, {}))?.files).not.toContain(relativeSystem)
})

it('distinguishes an empty global override from the default global config', async () => {
  await writeFile(join(root, '.gitconfig'), '[status]\n\tshowUntrackedFiles = all\n')
  settleWrites()
  vi.stubEnv('GIT_CONFIG_GLOBAL', '')
  expect((await readStampedGitConfig(repoA, {}))?.values.has('status.showuntrackedfiles')).toBe(
    false
  )
  vi.stubEnv('GIT_CONFIG_GLOBAL', undefined)
  expect((await readStampedGitConfig(repoA, {}))?.values.get('status.showuntrackedfiles')).toBe(
    'all'
  )
})

it('retries legacy capability after expiry and leaves ordinary failures unmemoized', async () => {
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', undefined)
  const localConfig = join(root, 'legacy-include')
  await writeFile(localConfig, '[status]\n\tshowUntrackedFiles = all\n')
  include(repoA, localConfig)
  settleWrites()
  const now = vi.spyOn(performance, 'now').mockReturnValue(1_000)
  let failure: { code: number; stderr: string } | null = {
    code: 129,
    stderr: "error: unknown option `show-scope'\n"
  }
  let legacyAvailable = true
  observeGit(async (args, _options, read) => {
    if (args.includes('--show-scope')) {
      if (failure) {
        throw failure
      }
    } else if (!legacyAvailable) {
      throw new Error('Fixture requires the scoped read once Git supports it')
    }
    return read()
  })
  expect((await readStampedGitConfig(repoA, {}))?.values.get('status.showuntrackedfiles')).toBe(
    'all'
  )
  failure = { code: 3, stderr: 'fatal: bad config line 1\n' }
  const legacy = await readStampedGitConfig(repoB, {})
  expect(legacy).not.toBeNull()
  expect(legacy?.files).not.toContain(localConfig)
  const path = process.env.PATH
  vi.stubEnv('PATH', [repoB, path].join(delimiter))
  legacyAvailable = false
  expect(await readStampedGitConfig(repoA, {})).toBeNull()
  failure = null
  expect((await readStampedGitConfig(repoA, {}))?.values.get('status.showuntrackedfiles')).toBe(
    'all'
  )

  vi.stubEnv('PATH', path)
  now.mockReturnValue(300_999)
  expect(await readStampedGitConfig(repoB, {})).toBe(legacy)
  now.mockReturnValue(301_001)
  expect((await readStampedGitConfig(repoA, {}))?.values.get('status.showuntrackedfiles')).toBe(
    'all'
  )
})

it('tracks a legacy config file across an empty read only in the checkout that observed it', async () => {
  const systemFile = join(root, 'legacy-system-config')
  await writeFile(systemFile, 'all')
  settleWrites()
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', undefined)
  observeGit(async (args, options, read) => {
    if (args.includes('--show-scope')) {
      throw Object.assign(new Error('Unsupported config scope'), {
        code: 129,
        stderr: "error: unknown option `show-scope'\n"
      })
    }
    const result = await read()
    const mode = await readFile(systemFile, 'utf8')
    if (options.cwd !== repoA || !mode) {
      return result
    }
    return {
      ...result,
      stdout:
        configRecord(args, 'system', systemFile, `status.showuntrackedfiles\n${mode}`) +
        result.stdout
    }
  })

  const initial = await readStampedGitConfig(repoA, {})
  expect(initial?.values.get('status.showuntrackedfiles')).toBe('all')
  expect(initial?.files).toContain(systemFile)

  await writeFile(systemFile, '')
  settleWrites()
  await readStampedGitConfig(repoA, {})
  const empty = await readStampedGitConfig(repoA, {})
  expect(empty?.values.has('status.showuntrackedfiles')).toBe(false)
  expect(empty?.files).toContain(systemFile)

  await writeFile(systemFile, 'no')
  settleWrites()
  expect((await readStampedGitConfig(repoA, {}))?.values.get('status.showuntrackedfiles')).toBe(
    'no'
  )
  const unrelated = await readStampedGitConfig(repoB, {})
  expect(unrelated).not.toBeNull()
  expect(unrelated?.files).not.toContain(systemFile)
})

it('rejects truncated and incomplete frames without seeding discovery', async () => {
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', undefined)
  const badSystemFile = join(root, 'incomplete-origin')
  await writeFile(badSystemFile, '')
  settleWrites()
  observeGit(async (args, options, read) => {
    const result = await read()
    if (options.cwd !== repoA) {
      return result
    }
    const valid = configRecord(args, 'system', badSystemFile, 'core.untrackedcache\ntrue')
    return { ...result, stdout: valid + (trailingNul ? 'local\0file:.git/config\0' : 'local') }
  })
  let trailingNul = false
  expect(await readStampedGitConfig(repoA, {})).toBeNull()
  trailingNul = true
  expect(await readStampedGitConfig(repoA, {})).toBeNull()
  const cold = await readStampedGitConfig(repoB, {})
  expect(cold).not.toBeNull()
  expect(cold?.files).not.toContain(badSystemFile)
})
