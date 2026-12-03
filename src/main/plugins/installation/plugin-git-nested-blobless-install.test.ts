import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { offlineGitEnv } from '../../git/command-runner/git-environment/git-process-env'
import { gitExecFileAsyncBuffer } from '../../git/command-runner/git-exec-file'
import { checkoutPluginGitSource, readPluginGitCommit } from './plugin-git-repository'

import { materializePluginGitTree, type PluginGitBytesRunner } from './plugin-git-tree'
import { pluginGitSupportsBlobFetch } from '../../../shared/plugins/installation/plugin-git-arguments'

const SHIM = join(__dirname, '../catalog/plugin-private-marketplace-ssh-shim.cjs')
const ENV_KEYS = [
  'GIT_NO_LAZY_FETCH',
  'GIT_SSH_COMMAND',
  'GIT_SSH_VARIANT',
  'ORCA_TEST_SSH_REPOSITORIES',
  'GIT_CONFIG_COUNT',
  'GIT_CONFIG_KEY_0',
  'GIT_CONFIG_VALUE_0'
] as const
const PLUGIN_PATH = 'plugins/tiny-panel'
// Why: the blobless branch needs Git 2.29+; older Git falls back to the full download and the cap
// fails on the unrelated payload, so skip rather than hard-require the version here.
const supportsBlobFetch = pluginGitSupportsBlobFetch(
  execFileSync('git', ['version'], { encoding: 'utf8' })
)

let root: string
let objects: { plugin: string; unrelated: string }
const savedEnv = new Map<string, string | undefined>()

const testGitBytes: PluginGitBytesRunner = async (args, options) =>
  (
    await gitExecFileAsyncBuffer(args, {
      cwd: options.cwd,
      timeout: options.timeoutMs,
      maxBuffer: options.maxBytes,
      ...(options.stdin !== undefined ? { stdin: options.stdin } : {}),
      ...(options.env !== undefined ? { env: options.env } : {})
    })
  ).stdout

/** Serves a local repository over `ssh://orca.test/catalog.git`; the variant picks the protocol. */
function serveOverSsh(variant: 'ssh' | 'simple'): void {
  const node = process.execPath.replaceAll('\\', '/')
  process.env.GIT_SSH_COMMAND = `"${node}" "${SHIM.replaceAll('\\', '/')}"`
  // Why: only the `ssh` variant forwards GIT_PROTOCOL, so `simple` leaves the server on protocol v0.
  process.env.GIT_SSH_VARIANT = variant
  process.env.ORCA_TEST_SSH_REPOSITORIES = JSON.stringify({ '/catalog.git': join(root, 'server') })
}

/** Installs the nested plugin at the commit, as a catalog source does.
 *  Why not `checkoutPluginGitSource`: it gates blobless on HTTPS, which cannot be served locally;
 *  the SSH shim exercises the same materializer and fetcher wiring. */
async function installNestedPlugin(input: {
  maxDownloadBytes: number
  blobless: boolean
}): Promise<{ plugin: string; unrelatedIsLocal: boolean; pluginIsLocal: boolean }> {
  const destination = join(root, 'installed')
  await mkdir(destination, { recursive: true })
  const { value } = await readPluginGitCommit(
    {
      url: 'ssh://git@orca.test/catalog.git',
      ref: '',
      workingDirectory: root,
      maxDownloadBytes: input.maxDownloadBytes,
      blobless: input.blobless
    },
    async (repository, commit, blobFetcher) => {
      await materializePluginGitTree({
        repository,
        commit,
        destination,
        path: PLUGIN_PATH,
        git: testGitBytes,
        ...(blobFetcher ? { blobFetcher } : {})
      })
      // Why offline: a read of a blob the clone lacks must fail, not lazily fetch it.
      const unrelatedIsLocal = await gitExecFileAsyncBuffer(['cat-file', '-e', objects.unrelated], {
        cwd: repository,
        env: offlineGitEnv()
      })
        .then(() => true)
        .catch(() => false)
      const pluginIsLocal = await gitExecFileAsyncBuffer(['cat-file', '-e', objects.plugin], {
        cwd: repository,
        env: offlineGitEnv()
      })
        .then(() => true)
        .catch(() => false)
      return {
        plugin: await readFile(join(destination, 'panel.json'), 'utf8'),
        unrelatedIsLocal,
        pluginIsLocal
      }
    }
  )
  return value
}

describe('nested plugin Git installs', () => {
  beforeEach(async () => {
    for (const key of ENV_KEYS) {
      savedEnv.set(key, process.env[key])
    }
    // Why: the plugin's own bounded fetch must supply the blobs; Git must not fetch them lazily.
    process.env.GIT_NO_LAZY_FETCH = '1'
    root = await mkdtemp(join(tmpdir(), 'orca-nested-plugin-'))
    const server = join(root, 'server')
    const git = (...args: string[]): string =>
      execFileSync('git', ['-C', server, ...args], { encoding: 'utf8' }).trim()
    execFileSync('git', ['init', '--quiet', server])
    await mkdir(join(server, 'plugins', 'tiny-panel'), { recursive: true })
    await mkdir(join(server, 'unrelated'), { recursive: true })
    await writeFile(join(server, 'plugins', 'tiny-panel', 'panel.json'), '{"name":"tiny"}')
    // Why random: repeated bytes compress away, and the cap must see the real size.
    await writeFile(join(server, 'unrelated', 'payload.bin'), randomBytes(4 * 1024 * 1024))
    git('add', '.')
    git(
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@t',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      'catalog'
    )
    git('config', 'uploadpack.allowFilter', 'true')
    objects = {
      plugin: git('rev-parse', `HEAD:${PLUGIN_PATH}/panel.json`),
      unrelated: git('rev-parse', 'HEAD:unrelated/payload.bin')
    }
  })

  afterEach(async () => {
    for (const [key, value] of savedEnv) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
    await rm(root, { recursive: true, force: true })
  })

  it.skipIf(!supportsBlobFetch)(
    'downloads only the nested plugin, never the repository around it',
    async () => {
      serveOverSsh('ssh')

      // Why the small cap: the repository's other files are larger than it, so a full download fails.
      const installed = await installNestedPlugin({
        maxDownloadBytes: 1024 * 1024,
        blobless: true
      })

      expect(installed.plugin).toBe('{"name":"tiny"}')
      expect(installed.pluginIsLocal).toBe(true)
      expect(installed.unrelatedIsLocal).toBe(false)
    }
  )

  it('falls back to a full download when the server refuses blob fetches', async () => {
    serveOverSsh('simple')

    const installed = await installNestedPlugin({
      maxDownloadBytes: 64 * 1024 * 1024,
      blobless: true
    })

    expect(installed.plugin).toBe('{"name":"tiny"}')
    expect(installed.unrelatedIsLocal).toBe(true)
  })

  it('installs a nested plugin over SSH in one download', async () => {
    serveOverSsh('ssh')
    const destination = join(root, 'installed-ssh')

    const commit = await checkoutPluginGitSource({
      url: 'ssh://git@orca.test/catalog.git',
      ref: '',
      path: PLUGIN_PATH,
      destination,
      workingDirectory: root,
      maxDownloadBytes: 64 * 1024 * 1024
    })

    expect(commit).toMatch(/^[0-9a-f]{40}$/)
    // Why: the plugin's own files land at the destination root, not under the repository path.
    expect(await readdir(destination)).toEqual(['panel.json'])
    expect(await readFile(join(destination, 'panel.json'), 'utf8')).toBe('{"name":"tiny"}')
  })
})
