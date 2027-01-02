import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mergeOpenSshCommandOptions } from '#shared/git/commands/git-ssh-policy-env'
import {
  PLUGIN_CATALOG_FILENAME,
  PLUGIN_CATALOG_VERSION
} from '#shared/plugins/catalog/plugin-catalog'
import { openCatalogCommit } from '../catalog/plugin-catalog-commit-copy'
import { resolveCatalogBloblessTransport } from '../catalog/plugin-catalog-fetch-round'
import { catalogReads, catalogsWithoutSingleImages } from '../catalog/plugin-catalog-read-state'
import { fetchPluginMarketplace } from '../catalog/plugin-marketplace-fetch'
import type { PluginMarketplaceRegisteredSource } from '../catalog/plugin-marketplace-store'
import {
  closeAllPluginGitControlSockets,
  hasDisallowedOpenSshControlOrVerboseArgs,
  parseResolvedPluginGitUrl,
  resolvePluginControlSocketPath,
  resolvePluginGitSshTransport,
  withPluginGitSshSocket,
  type PluginGitSshSession
} from './plugin-git-ssh-session'

const HTTPS_CATALOG_URL = 'https://github.com/stablyai/orca-community-plugins.git'

const FAKE_SSH_SHIM_JS = [
  "const { spawn } = require('node:child_process'), fs = require('node:fs')",
  'const argv = process.argv.slice(2)',
  "if (argv.includes('-O')) process.exit(0)",
  "const m = /^git-upload-pack '([^']+)'$/.exec(argv.at(-1) ?? '')",
  "const repo = m ? JSON.parse(process.env.ORCA_TEST_SSH_REPOSITORIES ?? '{}')[m[1]] : null",
  'if (!repo) process.exit(1)',
  "const sIdx = argv.indexOf('-S')",
  "const sock = sIdx >= 0 ? (argv[sIdx + 1]?.replaceAll('%%', '%') ?? null) : null",
  "if (sock) fs.writeFileSync(sock, '')",
  "const c = spawn('git', ['upload-pack', repo], { stdio: ['pipe', 'pipe', 'inherit'] })",
  'let bytes = 0',
  "c.stdin.on('error', () => {}); process.stdin.pipe(c.stdin)",
  "c.stdout.on('data', (d) => { bytes += d.length }); c.stdout.pipe(process.stdout)",
  "c.on('close', (code) => {",
  '  const line = JSON.stringify({ argv, sock, bytes })',
  "  fs.appendFileSync(process.env.ORCA_TEST_SSH_LOG, line + '\\n')",
  '  process.stdin.destroy(); process.exitCode = code ?? 1',
  '})'
].join('\n')

function makePngBytes(): Buffer {
  const bytes = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0)
  bytes.writeUInt32BE(13, 8)
  bytes.write('IHDR', 12, 'ascii')
  bytes.writeUInt32BE(128, 16)
  bytes.writeUInt32BE(128, 20)
  return bytes
}

type SshLogRecord = { argv: string[]; sock: string | null; bytes: number }

const tempRoots: string[] = []
const flush = (): Promise<void> => Promise.resolve().then(() => {})

afterEach(async () => {
  await closeAllPluginGitControlSockets()
  catalogReads.clear()
  catalogsWithoutSingleImages.clear()
  vi.unstubAllEnvs()
  await Promise.all(tempRoots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('plugin Git shared SSH sessions', () => {
  it('reuses one ControlMaster socket for insteadOf SSH refresh and on-demand images', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-plugin-ssh-test-'))
    tempRoots.push(root)
    const gitConfig = join(root, 'gitconfig')
    vi.stubEnv('GIT_CONFIG_GLOBAL', gitConfig)
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    vi.stubEnv('GIT_SSH_COMMAND', undefined)
    vi.stubEnv('GIT_SSH', undefined)

    if (process.platform === 'win32') {
      await writeFile(gitConfig, '[url "git@gh-work:"]\n\tinsteadOf = https://github.com/\n')
      expect(await resolveCatalogBloblessTransport(HTTPS_CATALOG_URL)).toEqual({
        protocol: 'ssh',
        blobless: false,
        reason: 'Windows OpenSSH does not support shared SSH connections'
      })
      return
    }

    const server = join(root, 'server')
    const fakeSsh = join(root, 'bin', 'ssh')
    const shimJs = join(root, 'ssh-shim.cjs')
    const sshLog = join(root, 'ssh-log.jsonl')
    await mkdir(join(server, 'assets'), { recursive: true })
    await mkdir(join(root, 'bin'), { recursive: true })

    const iconBytes = makePngBytes()
    const icon = {
      path: 'assets/icon.png',
      sha256: createHash('sha256').update(iconBytes).digest('hex'),
      width: 128,
      height: 128,
      alt: 'Demo icon'
    }
    await writeFile(join(server, 'assets', 'icon.png'), iconBytes)
    await writeFile(join(server, 'assets', 'heavy.bin'), randomBytes(512 * 1024))
    const release = {
      version: '1.0.0',
      commit: 'a'.repeat(40),
      contentHash: 'b'.repeat(64),
      execution: 'data',
      minimumOrca: '1.0.0',
      images: { icon }
    }
    const plugin = {
      id: 'acme.demo',
      source: { kind: 'git', url: 'https://github.com/acme/demo.git', ref: 'main' },
      categories: ['themes'],
      releases: [release]
    }
    const catalogJson = JSON.stringify({
      catalogVersion: PLUGIN_CATALOG_VERSION,
      name: 'Community Test',
      owner: 'stablyai',
      plugins: [plugin]
    })
    await writeFile(join(server, PLUGIN_CATALOG_FILENAME), catalogJson)
    const id = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false']
    execFileSync('git', ['init', '--quiet', '--initial-branch=main', server])
    execFileSync('git', ['-C', server, 'add', '.'])
    execFileSync('git', ['-C', server, ...id, 'commit', '-qm', 'seed'])
    execFileSync('git', ['-C', server, 'config', 'uploadpack.allowFilter', 'true'])
    execFileSync('git', ['-C', server, 'config', 'uploadpack.allowAnySHA1InWant', 'true'])

    await writeFile(shimJs, FAKE_SSH_SHIM_JS)
    await writeFile(fakeSsh, '#!/bin/sh\nexec "${ORCA_TEST_NODE}" "${ORCA_TEST_SHIM}" "$@"\n')
    await chmod(fakeSsh, 0o755)
    const writeConfig = (rewrite: string): Promise<void> =>
      writeFile(
        gitConfig,
        [
          `[url "${rewrite}"]`,
          '\tinsteadOf = https://github.com/',
          '[core]',
          `\tsshCommand = '${fakeSsh}'`,
          ''
        ].join('\n')
      )
    await writeConfig('git@gh-work:')
    vi.stubEnv('ORCA_TEST_NODE', process.execPath)
    vi.stubEnv('ORCA_TEST_SHIM', shimJs)
    vi.stubEnv('ORCA_TEST_SSH_LOG', sshLog)
    vi.stubEnv(
      'ORCA_TEST_SSH_REPOSITORIES',
      JSON.stringify({ 'stablyai/orca-community-plugins.git': server })
    )

    const source: PluginMarketplaceRegisteredSource = {
      id: 'community-test',
      source: { kind: 'git', url: HTTPS_CATALOG_URL, ref: 'main' },
      addedAt: 1
    }
    const first = await fetchPluginMarketplace(source)
    expect(catalogReads.get(HTTPS_CATALOG_URL)?.blobless).toBe(true)

    const warm = await fetchPluginMarketplace(source, {
      cachedSnapshot: {
        schemaVersion: 2,
        sourceId: source.id,
        source: source.source,
        marketplaceCommit: first.marketplaceCommit,
        fetchedAt: 1,
        marketplace: first.marketplace
      }
    })
    expect(warm.marketplaceCommit).toBe(first.marketplaceCommit)

    let fetchedIcon: Buffer | null = null
    const opened = await openCatalogCommit(
      HTTPS_CATALOG_URL,
      first.marketplaceCommit,
      async (read) => {
        const result = await read(new Map([['assets/icon.png', 1024 * 1024]]))
        fetchedIcon = result?.files.get('assets/icon.png') ?? null
        return result !== null
      }
    )
    expect(opened).toBe(true)
    expect(fetchedIcon).toEqual(iconBytes)

    const records = (await readFile(sshLog, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as SshLogRecord)
    expect(records.length).toBeGreaterThanOrEqual(4)
    const sockets = new Set(records.map((item) => item.sock))
    expect(sockets.size).toBe(1)
    expect([...sockets][0]).toMatch(/pg-[0-9a-f]{16}$/)
    for (const item of records) {
      expect(item.argv).toEqual(
        expect.arrayContaining([
          'BatchMode=yes',
          'LogLevel=INFO',
          'ControlMaster=auto',
          'ControlPersist=60',
          'ServerAliveInterval=15',
          'ServerAliveCountMax=3'
        ])
      )
    }
    expect((records[0]?.bytes ?? 0) + (records[1]?.bytes ?? 0)).toBeLessThan(128 * 1024)

    await writeConfig('gh-work:')
    const userless = await resolveCatalogBloblessTransport(HTTPS_CATALOG_URL)
    expect(userless.blobless).toBe(true)
    expect(userless.protocol).toBe('ssh')
  })

  it('isolates ControlPath sockets per SSH alias while sharing within one alias', async () => {
    if (process.platform === 'win32') {
      expect(await resolvePluginControlSocketPath('gh-personal', { platform: 'win32' })).toBeNull()
      return
    }
    const root = await mkdtemp(join(tmpdir(), 'orca-plugin-ssh-alias-'))
    tempRoots.push(root)
    const gitConfig = join(root, 'gitconfig')
    await writeFile(
      gitConfig,
      [
        '[url "git@gh-personal:stablyai/"]',
        '\tinsteadOf = https://github.com/stablyai/',
        '[url "git@gh-work:acme/"]',
        '\tinsteadOf = https://github.com/acme/',
        ''
      ].join('\n')
    )
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_CONFIG_GLOBAL: gitConfig,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_SSH_COMMAND: 'ssh'
    }
    delete env.GIT_SSH
    const opts = {
      allowedProtocols: 'https:ssh',
      shutdownSignal: new AbortController().signal,
      env
    }
    const official = await resolvePluginGitSshTransport(
      'https://github.com/stablyai/orca-plugins.git',
      opts
    )
    const community = await resolvePluginGitSshTransport(HTTPS_CATALOG_URL, opts)
    const work = await resolvePluginGitSshTransport(
      'https://github.com/acme/private-catalog.git',
      opts
    )
    expect(official.blobless && official.sshSession?.socketPath).toBeTruthy()
    expect(community.sshSession?.socketPath).toBe(official.sshSession?.socketPath)
    expect(work.blobless && work.sshSession?.socketPath).toBeTruthy()
    expect(work.sshSession?.socketPath).not.toBe(official.sshSession?.socketPath)
  })

  it('serializes concurrent cold handshakes without a TOCTOU race and honors aborts', async () => {
    const session: PluginGitSshSession = {
      socketPath: '/tmp/orca-test-cold-gate-sock',
      sshCommand: 'ssh',
      sshExecutable: 'ssh'
    }
    let bound = false
    const events: string[] = []
    const started1 = Promise.withResolvers<void>()
    const release1 = Promise.withResolvers<void>()
    const controller = new AbortController()
    const runSlot = <T>(fn: () => Promise<T>): Promise<T> =>
      withPluginGitSshSocket(session, controller.signal, fn, async () => bound)

    const first = runSlot(async () => {
      events.push('start-1')
      started1.resolve()
      await release1.promise
      bound = true
      events.push('end-1')
      return 'one'
    })
    const second = runSlot(async () => {
      events.push('start-2', 'end-2')
      return 'two'
    })
    await started1.promise
    await flush()
    expect(events).toEqual(['start-1'])

    release1.resolve()
    expect(await Promise.all([first, second])).toEqual(['one', 'two'])
    expect(events).toEqual(['start-1', 'end-1', 'start-2', 'end-2'])

    const warmGate = Promise.withResolvers<void>()
    const warmStarts: string[] = []
    const warm = Promise.all(
      ['a', 'b'].map((tag) =>
        runSlot(async () => {
          warmStarts.push(tag)
          await warmGate.promise
        })
      )
    )
    await flush()
    expect(warmStarts).toEqual(['a', 'b'])
    warmGate.resolve()
    await warm

    controller.abort()
    let ranAfterAbort = false
    await expect(
      runSlot(async () => {
        ranAfterAbort = true
      })
    ).rejects.toThrow('The operation was aborted.')
    expect(ranAfterAbort).toBe(false)
  })

  it('enforces URL, tokenizer, socket-path, and platform security boundaries', async () => {
    expect(parseResolvedPluginGitUrl('https://github.com/stablyai/orca-plugins.git')).toEqual({
      protocol: 'https'
    })
    expect(parseResolvedPluginGitUrl('git@gh-work:stablyai/orca-plugins.git')).toEqual({
      protocol: 'ssh',
      host: 'gh-work',
      port: '',
      username: 'git'
    })
    expect(parseResolvedPluginGitUrl('gh-work:stablyai/orca-plugins.git')).toEqual({
      protocol: 'ssh',
      host: 'gh-work',
      port: '',
      username: ''
    })
    for (const unsafe of [
      'file:///etc/passwd',
      'file:/etc/passwd',
      'ext::sh -c id',
      'http://example.com/repo.git',
      '/tmp/local-repo',
      'C:/repo',
      'C:\\repo',
      '-evil:repo.git',
      'gh-work:../secret.git'
    ]) {
      expect(parseResolvedPluginGitUrl(unsafe), unsafe).toBeNull()
    }
    for (const cmd of [
      'ssh -v',
      'ssh -4v',
      'ssh -M',
      'ssh -S none',
      'ssh -S/tmp/s',
      'ssh -4S/tmp/s',
      'ssh -o ControlMaster=no',
      'ssh -oControlPath=/tmp/s',
      'ssh -o "ControlPersist 10m"',
      "ssh -o 'ControlPath none'",
      'ssh -o'
    ]) {
      expect(hasDisallowedOpenSshControlOrVerboseArgs(cmd), cmd).toBe(true)
    }
    for (const cmd of [
      'ssh',
      'ssh -i /home/dev/v-key -F /tmp/S-cfg -o IdentitiesOnly=yes',
      '/opt/homebrew/bin/ssh -i/tmp/M-key'
    ]) {
      expect(hasDisallowedOpenSshControlOrVerboseArgs(cmd), cmd).toBe(false)
    }
    const badMerge: [string, string?][] = [
      ['plink -batch'],
      ['"node" "shim.cjs"'],
      ['ssh; id'],
      ['ssh', 'plink']
    ]
    for (const [cmd, variant] of badMerge) {
      expect(mergeOpenSshCommandOptions(cmd, '-o LogLevel=INFO', variant)).toBeNull()
    }
    expect(mergeOpenSshCommandOptions('ssh -i /key', '-o LogLevel=INFO')).toBe(
      'ssh -o LogLevel=INFO -i /key'
    )
    expect(await resolvePluginControlSocketPath('k', { platform: 'win32' })).toBeNull()
    if (process.platform !== 'win32') {
      const socketPath = await resolvePluginControlSocketPath('dollar-check', {
        env: { XDG_RUNTIME_DIR: '/tmp/bad$HOME' },
        tempDir: '/tmp/also$BAD'
      })
      expect(socketPath).toBeTruthy()
      if (socketPath) {
        expect(socketPath).not.toContain('$')
        expect(Buffer.byteLength(socketPath, 'utf8')).toBeLessThanOrEqual(
          process.platform === 'darwin' ? 86 : 90
        )
      }
    }
  })
})
