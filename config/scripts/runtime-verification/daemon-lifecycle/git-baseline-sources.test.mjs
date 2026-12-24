import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as processHost from '@orca/process-host'
import { readGitBaselineSources } from './git-baseline-sources.mjs'

const roots = []
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'orca-git-baseline-sources-'))
  roots.push(root)
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'no-global-config'))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  const git = (cwd, ...args) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
      { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    )
  const origin = join(root, 'origin')
  mkdirSync(join(origin, 'src/old'), { recursive: true })
  git(origin, 'init', '--quiet')
  writeFileSync(join(origin, 'src/old/version.ts'), 'export const VERSION = 67\n')
  git(origin, 'add', '.')
  git(origin, '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'baseline')
  git(origin, 'tag', 'v1.0.0')
  git(origin, 'config', 'uploadpack.allowFilter', 'true')
  return { root, origin, git }
}

const MOVED_SOURCE = new Map([['src/new/version.ts', 'v1.0.0:src/old/version.ts']])

describe('readGitBaselineSources', () => {
  it('reads a moved source whose blob a blob:none clone must fetch from its remote', () => {
    const { root, origin, git } = fixture()
    const clone = join(root, 'clone')
    git(
      root,
      'clone',
      '--quiet',
      '--no-checkout',
      '--filter=blob:none',
      pathToFileURL(origin).href,
      clone
    )
    const missing = git(clone, 'rev-list', '--objects', '--missing=print', 'v1.0.0^{tree}')
    expect(missing).toMatch(/^\?/m)

    const sources = readGitBaselineSources(clone, 'v1.0.0', MOVED_SOURCE)

    expect(sources.get(resolve(clone, 'src/new/version.ts'))).toEqual({
      contents: 'export const VERSION = 67\n',
      resolveDir: dirname(resolve(clone, 'src/old/version.ts'))
    })
  })

  it('names an absent source', () => {
    const { origin } = fixture()
    expect(() =>
      readGitBaselineSources(origin, 'v1.0.0', new Map([['src/gone.ts', 'v1.0.0:src/gone.ts']]))
    ).toThrow('Pinned Git baseline source is absent: v1.0.0:src/gone.ts')
  })

  it('reports the failing git command with its stderr', () => {
    const { origin } = fixture()
    expect(() =>
      readGitBaselineSources(origin, 'v9.9.9', new Map([['src/a.ts', 'v9.9.9:src/a.ts']]))
    ).toThrow(/git ls-tree --name-only v9\.9\.9 -- src\/a\.ts src\/a\.ts exited with code 128: .+/)
  })

  it('gives network-backed reads a minute and reports a silent timeout', () => {
    const { origin } = fixture()
    const runProcessSync = processHost.runProcessSync
    const timeouts = []
    vi.spyOn(processHost, 'runProcessSync').mockImplementation((spec) => {
      timeouts.push(spec.timeoutMs)
      if (spec.args[0] !== 'show') {
        return runProcessSync(spec)
      }
      // A killed lazy fetch exits with no code and no stderr.
      return {
        code: null,
        signal: 'SIGKILL',
        stdout: '',
        stderr: '',
        outputTruncated: false,
        timedOut: true
      }
    })

    expect(() => readGitBaselineSources(origin, 'v1.0.0', MOVED_SOURCE)).toThrow(
      'Cannot read pinned Git baseline sources: git show v1.0.0:src/old/version.ts timed out after 60s'
    )
    expect(timeouts).toEqual([60_000, 60_000])
  })
})
