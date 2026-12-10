import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { offlineGitEnv } from '../../git/command-runner/git-environment/git-process-env'
import { gitExecFileAsyncBuffer } from '../../git/command-runner/git-exec-file'
import { pluginGitUrlResolvesToHttps, readPluginGitCommit } from './plugin-git-repository'

const SHIM = join(__dirname, '../catalog/plugin-private-marketplace-ssh-shim.cjs')
const ENV_KEYS = [
  'GIT_SSH_COMMAND',
  'GIT_SSH_VARIANT',
  'ORCA_TEST_SSH_REPOSITORIES',
  'GIT_CONFIG_COUNT',
  'GIT_CONFIG_KEY_0',
  'GIT_CONFIG_VALUE_0'
] as const

let root: string
let objects: { small: string; large: string }
const savedEnv = new Map<string, string | undefined>()

/** Serves a local repository over `ssh://orca.test/catalog.git`; the variant picks the protocol. */
function serveOverSsh(variant: 'ssh' | 'simple'): void {
  const node = process.execPath.replaceAll('\\', '/')
  process.env.GIT_SSH_COMMAND = `"${node}" "${SHIM.replaceAll('\\', '/')}"`
  // Why: only the `ssh` variant forwards GIT_PROTOCOL, so `simple` leaves the server on protocol v0.
  process.env.GIT_SSH_VARIANT = variant
  process.env.ORCA_TEST_SSH_REPOSITORIES = JSON.stringify({ '/catalog.git': join(root, 'server') })
}

const BLOBLESS_INPUT = {
  url: 'ssh://git@orca.test/catalog.git',
  ref: '',
  maxDownloadBytes: 64 * 1024 * 1024,
  blobless: true
}

function readSmallBlob(reads: boolean[], locals: number[] = []) {
  return readPluginGitCommit(
    { ...BLOBLESS_INPUT, workingDirectory: root },
    async (repository, _commit, blobFetcher) => {
      reads.push(blobFetcher !== undefined)
      // Why recorded: none of a blobless clone's blobs are local before a fetch.
      locals.push((await blobFetcher?.fetchObjects([objects.small])) ?? -1)
      // Why offline: a read of a blob the clone lacks must fail, not lazily fetch it.
      const options = { cwd: repository, env: offlineGitEnv() }
      const largeIsLocal = await gitExecFileAsyncBuffer(['cat-file', '-e', objects.large], options)
        .then(() => true)
        .catch(() => false)
      const small = await gitExecFileAsyncBuffer(['cat-file', 'blob', objects.small], options)
      return { small: small.stdout.toString('utf8'), largeIsLocal }
    }
  )
}

describe('blobless plugin Git reads', () => {
  beforeEach(async () => {
    for (const key of ENV_KEYS) {
      savedEnv.set(key, process.env[key])
    }
    root = await mkdtemp(join(tmpdir(), 'orca-blobless-read-'))
    const server = join(root, 'server')
    const git = (...args: string[]): string =>
      execFileSync('git', ['-C', server, ...args], { encoding: 'utf8' }).trim()
    execFileSync('git', ['init', '--quiet', server])
    await writeFile(join(server, 'small.txt'), 'small')
    await writeFile(join(server, 'large.bin'), Buffer.alloc(256 * 1024, 7))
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
      small: git('rev-parse', 'HEAD:small.txt'),
      large: git('rev-parse', 'HEAD:large.bin')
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

  it('downloads only the blobs the read fetches', async () => {
    serveOverSsh('ssh')
    const reads: boolean[] = []
    const locals: number[] = []

    const { value } = await readSmallBlob(reads, locals)

    expect(reads).toEqual([true])
    expect(locals).toEqual([0])
    expect(value).toEqual({ small: 'small', largeIsLocal: false })
  })

  it('reports blobs a server ignoring the filter already sent', async () => {
    serveOverSsh('ssh')
    execFileSync('git', ['-C', join(root, 'server'), 'config', 'uploadpack.allowFilter', 'false'])
    const local: number[] = []

    await readPluginGitCommit(
      { ...BLOBLESS_INPUT, workingDirectory: root },
      async (_repository, _commit, blobFetcher) => {
        local.push((await blobFetcher?.fetchObjects([objects.small, objects.small])) ?? -1)
      }
    )

    expect(local).toEqual([1])
  })

  it('redoes the read from a full download when the server refuses blob fetches', async () => {
    // Protocol v0 without uploadpack.allowAnySHA1InWant accepts the filter but refuses wants by blob id.
    serveOverSsh('simple')
    const reads: boolean[] = []

    const { value } = await readSmallBlob(reads)

    expect(reads).toEqual([true, false])
    expect(value).toEqual({ small: 'small', largeIsLocal: true })
  })

  it('fetches by size only the blobs up to the limit, inclusive', async () => {
    serveOverSsh('ssh')

    const { value } = await readPluginGitCommit(
      { ...BLOBLESS_INPUT, workingDirectory: root },
      async (_repository, _commit, blobFetcher) => [
        ...((await blobFetcher?.fetchBlobsUpTo([objects.small, objects.large], 'small'.length)) ??
          [])
      ]
    )

    expect(value).toEqual([objects.small])
  })

  it('fails without a full download when a blob fetch fails in transport', async () => {
    serveOverSsh('ssh')
    const log = join(root, 'connections.log')
    const flaky = join(root, 'flaky-connection.cjs')
    // Serves the first connection (the blobless clone) and drops every later one.
    await writeFile(
      flaky,
      [
        "const fs = require('node:fs')",
        'const [log, shim] = process.argv.splice(2, 2)',
        "const first = !fs.existsSync(log) || fs.readFileSync(log, 'utf8') === ''",
        "fs.appendFileSync(log, 'x')",
        "if (!first) { process.stderr.write('Connection reset by peer\\n'); process.exit(255) }",
        'require(shim)'
      ].join('\n')
    )
    process.env.GIT_SSH_COMMAND = [process.execPath, flaky, log, SHIM]
      .map((part) => `"${part.replaceAll('\\', '/')}"`)
      .join(' ')
    const reads: boolean[] = []

    await expect(readSmallBlob(reads)).rejects.toThrow('Connection reset by peer')

    expect(reads).toEqual([true])
    expect(await readFile(log, 'utf8')).toBe('xx')
  })

  it('reads blobless only when insteadOf leaves the URL on HTTPS', async () => {
    const url = 'https://orca.test/catalog.git'
    expect(await pluginGitUrlResolvesToHttps(url)).toBe(true)

    process.env.GIT_CONFIG_COUNT = '1'
    process.env.GIT_CONFIG_KEY_0 = 'url.ssh://git@orca.test/.insteadOf'
    process.env.GIT_CONFIG_VALUE_0 = 'https://orca.test/'

    expect(await pluginGitUrlResolvesToHttps(url)).toBe(false)
  })

  it('tries a failing first download once', async () => {
    const log = join(root, 'connections.log')
    const counter = join(root, 'count-connection.cjs')
    await writeFile(
      counter,
      "require('node:fs').appendFileSync(process.argv[2], 'x'); process.exit(1)\n"
    )
    const node = process.execPath.replaceAll('\\', '/')
    process.env.GIT_SSH_COMMAND = `"${node}" "${counter.replaceAll('\\', '/')}" "${log.replaceAll('\\', '/')}"`
    // Why: an auto variant probes the command with `-G` first, which would count as a connection.
    process.env.GIT_SSH_VARIANT = 'ssh'

    await expect(
      readPluginGitCommit({ ...BLOBLESS_INPUT, workingDirectory: root }, async () => null)
    ).rejects.toThrow()

    expect(await readFile(log, 'utf8')).toBe('x')
  })
})
