import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const SCRIPT = resolve(import.meta.dirname, 'install-orca-server.sh')
const dirs = []
const servers = []

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise((done) => server.close(done))
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeSandbox(prefix = 'orca-server-installer-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function buildFixtureTarball(sandbox, version, arch, banner = `orca-ide ${version}-${arch}`) {
  const stage = join(sandbox, `tar-stage-${version}-${arch}`)
  const topDir = `orca-server-${version}-linux-${arch}`
  const binDir = join(stage, topDir, 'bin')
  mkdirSync(binDir, { recursive: true })
  const binPath = join(binDir, 'orca-ide')
  writeFileSync(
    binPath,
    `#!/bin/sh\nif [ "\${1:-}" = "--version" ]; then\n  printf '%s\\n' '${banner}'\n  exit 0\nfi\nprintf 'args:%s\\n' "$*"\n`,
    { mode: 0o755 }
  )
  const archiveName = `orca-server-linux-${arch}.tar.gz`
  const archivePath = join(sandbox, `${version}-${archiveName}`)
  execFileSync('tar', ['-czf', archivePath, '-C', stage, topDir])
  const bytes = readFileSync(archivePath)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  return { archiveName, bytes, sha256 }
}

async function startFixtureServer({ latestTag, releases, checksumOverride = null }) {
  const requests = []
  const server = createServer((req, res) => {
    const url = req.url ?? '/'
    requests.push(`${req.method} ${url}`)
    if (url === '/releases/latest') {
      res.writeHead(302, { Location: `/releases/tag/${latestTag}` })
      res.end()
      return
    }
    if (url === `/releases/tag/${latestTag}`) {
      res.writeHead(200)
      res.end()
      return
    }
    const match = /^\/releases\/download\/([^/]+)\/([^/]+)$/.exec(url)
    if (match) {
      const [, tag, file] = match
      const rel = releases[tag]
      if (!rel) {
        res.writeHead(404)
        res.end('not found')
        return
      }
      if (file === 'orca-server-sha256sums.txt') {
        const body =
          checksumOverride ??
          Object.values(rel)
            .map((entry) => `${entry.sha256}  ${entry.archiveName}\n`)
            .join('')
        res.writeHead(200, { 'Content-Type': 'text/plain' })
        res.end(body)
        return
      }
      const artifact = Object.values(rel).find((entry) => entry.archiveName === file)
      if (artifact) {
        res.writeHead(200, { 'Content-Type': 'application/gzip' })
        res.end(artifact.bytes)
        return
      }
    }
    res.writeHead(404)
    res.end('not found')
  })
  servers.push(server)
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address()
  return { baseUrl: `http://127.0.0.1:${address.port}/releases`, requests }
}

function writeShim(dir, name, body) {
  const file = join(dir, name)
  writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  chmodSync(file, 0o755)
}

function runInstaller({
  sandbox,
  args = [],
  baseUrl,
  shims = {},
  extraEnv = {},
  cwd = undefined,
  pathOverride = undefined
}) {
  const home = join(sandbox, 'home')
  const xdgData = join(sandbox, 'xdg-data')
  const shimDir = join(sandbox, 'shims')
  mkdirSync(home, { recursive: true })
  mkdirSync(xdgData, { recursive: true })
  mkdirSync(shimDir, { recursive: true })

  for (const [name, body] of Object.entries(shims)) {
    writeShim(shimDir, name, body)
  }

  return new Promise((resolveRun, rejectRun) => {
    const child = spawn('/bin/sh', [SCRIPT, ...args], {
      cwd,
      env: {
        HOME: home,
        XDG_DATA_HOME: xdgData,
        PATH: pathOverride ?? `${shimDir}:/usr/bin:/bin`,
        ORCA_RELEASE_BASE_URL: baseUrl,
        ...extraEnv
      },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', rejectRun)
    child.on('close', (status) => {
      resolveRun({ status, stdout, stderr, home, xdgData })
    })
  })
}

const LINUX_X64_SHIMS = {
  id: 'if [ "${1:-}" = "-u" ]; then echo 1000; else /usr/bin/id "$@"; fi',
  uname: 'if [ "${1:-}" = "-s" ]; then echo Linux; else echo x86_64; fi',
  getconf: 'echo "glibc 2.39"',
  ldd: 'echo "ldd (GNU libc) 2.39"'
}

const isLinux = process.platform === 'linux'

describe('install-orca-server.sh', () => {
  it('passes POSIX sh syntax validation and avoids bash/python3/sudo dependencies', () => {
    const syntax = spawnSync('/bin/sh', ['-n', SCRIPT], { encoding: 'utf8' })
    expect(syntax.status, syntax.stderr).toBe(0)

    const source = readFileSync(SCRIPT, 'utf8')
    expect(source.startsWith('#!/bin/sh\n')).toBe(true)
    const codeLines = source
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n')
    expect(codeLines).not.toMatch(/\bpython3?\b/)
    expect(codeLines).not.toMatch(/\bsudo\b/)
    expect(codeLines).not.toMatch(/\bbash\b/)
  })

  it.skipIf(!isLinux)(
    'installs x64 via /releases/latest HEAD redirect, verifies SHA-256, and writes owned wrapper without touching shell profiles',
    async () => {
      const sandbox = makeSandbox()
      const x64 = buildFixtureTarball(sandbox, '1.9.0', 'x64')
      const arm64 = buildFixtureTarball(sandbox, '1.9.0', 'arm64')
      const server = await startFixtureServer({
        latestTag: 'v1.9.0',
        releases: { 'v1.9.0': { x64, arm64 } }
      })

      const result = await runInstaller({
        sandbox,
        baseUrl: server.baseUrl,
        shims: LINUX_X64_SHIMS
      })

      expect(result.status, result.stderr).toBe(0)
      const installRoot = join(result.xdgData, 'orca-server')
      const versionDir = join(installRoot, 'versions', '1.9.0')
      const currentLink = join(installRoot, 'current')
      const wrapper = join(result.home, '.local', 'bin', 'orca-ide')

      expect(lstatSync(currentLink).isSymbolicLink()).toBe(true)
      expect(readlinkSync(currentLink)).toBe('versions/1.9.0')
      expect(statSync(installRoot).mode & 0o777).toBe(0o700)
      expect(existsSync(join(versionDir, 'bin', 'orca-ide'))).toBe(true)
      expect(
        readdirSync(join(installRoot, 'versions')).filter((name) => name.startsWith('.staging-'))
      ).toEqual([])

      expect(existsSync(join(result.home, '.bashrc'))).toBe(false)
      expect(existsSync(join(result.home, '.zshrc'))).toBe(false)
      expect(result.stdout).toContain('export PATH="$HOME/.local/bin:$PATH"')
      expect(result.stdout).toContain('orca-ide serve service install')
      expect(result.stdout).toContain('orca-ide serve --supervise')
      expect(server.requests).toContain('HEAD /releases/latest')
      expect(server.requests).toContain(
        'GET /releases/download/v1.9.0/orca-server-linux-x64.tar.gz'
      )
      expect(execFileSync(wrapper, ['--version'], { encoding: 'utf8' }).trim()).toBe(
        'orca-ide 1.9.0-x64'
      )
    }
  )

  it.skipIf(!isLinux)('installs arm64 for an explicit --version', async () => {
    const sandbox = makeSandbox()
    const arm64 = buildFixtureTarball(sandbox, '1.9.2', 'arm64')
    const server = await startFixtureServer({
      latestTag: 'v1.9.0',
      releases: { 'v1.9.2': { arm64 } }
    })

    const result = await runInstaller({
      sandbox,
      args: ['--version', 'v1.9.2'],
      baseUrl: server.baseUrl,
      shims: {
        ...LINUX_X64_SHIMS,
        uname: 'if [ "${1:-}" = "-s" ]; then echo Linux; else echo aarch64; fi',
        getconf: 'echo "glibc 2.35"',
        ldd: 'echo "ldd (GNU libc) 2.35"'
      }
    })

    expect(result.status, result.stderr).toBe(0)
    expect(server.requests).not.toContain('HEAD /releases/latest')
    expect(server.requests).toContain(
      'GET /releases/download/v1.9.2/orca-server-linux-arm64.tar.gz'
    )
    const wrapper = join(result.home, '.local', 'bin', 'orca-ide')
    expect(execFileSync(wrapper, ['--version'], { encoding: 'utf8' }).trim()).toBe(
      'orca-ide 1.9.2-arm64'
    )
  })

  it.skipIf(!isLinux)('refuses to extract when SHA-256 checksum mismatches', async () => {
    const sandbox = makeSandbox()
    const x64 = buildFixtureTarball(sandbox, '1.9.0', 'x64')
    const server = await startFixtureServer({
      latestTag: 'v1.9.0',
      releases: { 'v1.9.0': { x64 } },
      checksumOverride: `${'0'.repeat(64)}  orca-server-linux-x64.tar.gz\n`
    })

    const result = await runInstaller({
      sandbox,
      args: ['--version', 'v1.9.0'],
      baseUrl: server.baseUrl,
      shims: LINUX_X64_SHIMS
    })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(/SHA-256 mismatch/i)
    const installRoot = join(result.xdgData, 'orca-server')
    expect(existsSync(join(installRoot, 'versions', '1.9.0'))).toBe(false)
    expect(existsSync(join(result.home, '.local', 'bin', 'orca-ide'))).toBe(false)
    expect(existsSync(join(installRoot, 'versions'))).toBe(false)
  })

  it.skipIf(!isLinux)('refuses to run as root before making network calls', async () => {
    const sandbox = makeSandbox()
    const server = await startFixtureServer({ latestTag: 'v1.9.0', releases: {} })

    const result = await runInstaller({
      sandbox,
      baseUrl: server.baseUrl,
      shims: { id: 'if [ "${1:-}" = "-u" ]; then echo 0; else /usr/bin/id "$@"; fi' }
    })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(/root/i)
    expect(server.requests).toEqual([])
  })

  it.skipIf(!isLinux)(
    'refuses musl libc and glibc < 2.28 before making network calls',
    async () => {
      const server = await startFixtureServer({ latestTag: 'v1.9.0', releases: {} })

      const muslRes = await runInstaller({
        sandbox: makeSandbox('orca-musl-'),
        baseUrl: server.baseUrl,
        shims: {
          ...LINUX_X64_SHIMS,
          ldd: 'echo "musl libc (x86_64)" >&2; exit 1'
        }
      })
      expect(muslRes.status).not.toBe(0)
      expect(muslRes.stderr).toMatch(/musl/i)
      expect(muslRes.stderr).toMatch(/2\.28/)

      const oldGlibcRes = await runInstaller({
        sandbox: makeSandbox('orca-oldglibc-'),
        baseUrl: server.baseUrl,
        shims: {
          ...LINUX_X64_SHIMS,
          getconf: 'echo "glibc 2.27"',
          ldd: 'echo "ldd (GNU libc) 2.27"'
        }
      })
      expect(oldGlibcRes.status).not.toBe(0)
      expect(oldGlibcRes.stderr).toMatch(/2\.27/)
      expect(oldGlibcRes.stderr).toMatch(/2\.28/)
      expect(server.requests).toEqual([])
    }
  )

  it.skipIf(!isLinux)('refuses to clobber a foreign ~/.local/bin/orca-ide binary', async () => {
    const sandbox = makeSandbox()
    const x64 = buildFixtureTarball(sandbox, '1.9.0', 'x64')
    const server = await startFixtureServer({
      latestTag: 'v1.9.0',
      releases: { 'v1.9.0': { x64 } }
    })

    const foreignBin = join(sandbox, 'home', '.local', 'bin', 'orca-ide')
    mkdirSync(join(sandbox, 'home', '.local', 'bin'), { recursive: true })
    const foreignContent = '#!/bin/sh\necho custom-foreign-binary\n'
    writeFileSync(foreignBin, foreignContent, { mode: 0o755 })

    const result = await runInstaller({
      sandbox,
      args: ['--version', 'v1.9.0'],
      baseUrl: server.baseUrl,
      shims: LINUX_X64_SHIMS
    })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(/Refusing to overwrite/i)
    expect(readFileSync(foreignBin, 'utf8')).toBe(foreignContent)
    expect(server.requests).toEqual([])
  })

  it.skipIf(!isLinux)('re-runs idempotently and upgrades cleanly on an owned wrapper', async () => {
    const sandbox = makeSandbox()
    const v1 = buildFixtureTarball(sandbox, '1.9.0', 'x64')
    const v2 = buildFixtureTarball(sandbox, '1.9.1', 'x64')
    const server = await startFixtureServer({
      latestTag: 'v1.9.0',
      releases: { 'v1.9.0': { x64: v1 }, 'v1.9.1': { x64: v2 } }
    })

    const first = await runInstaller({
      sandbox,
      args: ['--version', 'v1.9.0'],
      baseUrl: server.baseUrl,
      shims: LINUX_X64_SHIMS
    })
    expect(first.status, first.stderr).toBe(0)

    const requestsAfterFirst = server.requests.length
    const rerun = await runInstaller({
      sandbox,
      args: ['--version', 'v1.9.0'],
      baseUrl: server.baseUrl,
      shims: LINUX_X64_SHIMS
    })
    expect(rerun.status, rerun.stderr).toBe(0)
    expect(server.requests.length).toBe(requestsAfterFirst)

    const upgrade = await runInstaller({
      sandbox,
      args: ['--version', 'v1.9.1'],
      baseUrl: server.baseUrl,
      shims: LINUX_X64_SHIMS
    })
    expect(upgrade.status, upgrade.stderr).toBe(0)

    const installRoot = join(upgrade.xdgData, 'orca-server')
    const wrapper = join(upgrade.home, '.local', 'bin', 'orca-ide')
    expect(readlinkSync(join(installRoot, 'current'))).toBe('versions/1.9.1')
    expect(execFileSync(wrapper, ['--version'], { encoding: 'utf8' }).trim()).toBe(
      'orca-ide 1.9.1-x64'
    )
    expect(existsSync(join(installRoot, 'versions', '1.9.0', 'bin', 'orca-ide'))).toBe(true)
  })

  it.skipIf(!isLinux)(
    'preserves working current launcher on forced promotion failure and promotes reinstalls atomically',
    async () => {
      const sandbox = makeSandbox()
      const v1 = buildFixtureTarball(sandbox, '1.9.0', 'x64')
      const server = await startFixtureServer({
        latestTag: 'v1.9.0',
        releases: { 'v1.9.0': { x64: v1 } }
      })

      const initial = await runInstaller({
        sandbox,
        args: ['--version', 'v1.9.0'],
        baseUrl: server.baseUrl,
        shims: LINUX_X64_SHIMS
      })
      expect(initial.status, initial.stderr).toBe(0)

      const installRoot = join(initial.xdgData, 'orca-server')
      const wrapper = join(initial.home, '.local', 'bin', 'orca-ide')
      rmSync(join(installRoot, 'versions', '1.9.0', '.install-complete'))

      const failedPromote = await runInstaller({
        sandbox,
        args: ['--version', 'v1.9.0'],
        baseUrl: server.baseUrl,
        shims: { ...LINUX_X64_SHIMS, mv: 'exit 1' }
      })
      expect(failedPromote.status).not.toBe(0)
      expect(readlinkSync(join(installRoot, 'current'))).toBe('versions/1.9.0')
      expect(execFileSync(wrapper, ['--version'], { encoding: 'utf8' }).trim()).toBe(
        'orca-ide 1.9.0-x64'
      )
      expect(
        readdirSync(join(installRoot, 'versions')).filter((name) => name.startsWith('.staging-'))
      ).toEqual([])

      rmSync(join(sandbox, 'shims', 'mv'))
      const reinstalled = await runInstaller({
        sandbox,
        args: ['--version', 'v1.9.0'],
        baseUrl: server.baseUrl,
        shims: LINUX_X64_SHIMS
      })
      expect(reinstalled.status, reinstalled.stderr).toBe(0)
      expect(readlinkSync(join(installRoot, 'current'))).toMatch(/^versions\/1\.9\.0-/)
      expect(existsSync(join(installRoot, 'versions', '1.9.0', 'bin', 'orca-ide'))).toBe(true)
      expect(execFileSync(wrapper, ['--version'], { encoding: 'utf8' }).trim()).toBe(
        'orca-ide 1.9.0-x64'
      )

      const reqCount = server.requests.length
      const idempotent = await runInstaller({
        sandbox,
        args: ['--version', 'v1.9.0'],
        baseUrl: server.baseUrl,
        shims: LINUX_X64_SHIMS
      })
      expect(idempotent.status, idempotent.stderr).toBe(0)
      expect(server.requests.length).toBe(reqCount)
    }
  )

  it.skipIf(!isLinux)(
    'refuses unrecognized existing destinations and preserves custom directory permissions on 404',
    async () => {
      const sandbox = makeSandbox()
      const server = await startFixtureServer({ latestTag: 'v1.9.0', releases: {} })

      const dirWithVersions = join(sandbox, 'existing-versions')
      const userFile = join(dirWithVersions, 'versions', '1.2.3', 'user-file')
      mkdirSync(join(dirWithVersions, 'versions', '1.2.3'), { recursive: true })
      writeFileSync(userFile, 'keep-me\n')
      chmodSync(dirWithVersions, 0o755)
      chmodSync(join(dirWithVersions, 'versions'), 0o755)

      const res1 = await runInstaller({
        sandbox,
        args: ['--version', 'v1.2.3', '--install-dir', dirWithVersions],
        baseUrl: server.baseUrl,
        shims: LINUX_X64_SHIMS
      })
      expect(res1.status).not.toBe(0)
      expect(res1.stderr).toMatch(/not a recognized Orca Server installation/i)
      expect(readFileSync(userFile, 'utf8')).toBe('keep-me\n')
      expect(statSync(dirWithVersions).mode & 0o777).toBe(0o755)
      expect(statSync(join(dirWithVersions, 'versions')).mode & 0o777).toBe(0o755)

      const sharedDir = join(sandbox, 'shared-project')
      mkdirSync(sharedDir, { recursive: true })
      writeFileSync(join(sharedDir, 'README.md'), '# project\n')
      chmodSync(sharedDir, 0o755)

      const res2 = await runInstaller({
        sandbox,
        args: ['--version', 'v1.9.0', '--install-dir', sharedDir],
        baseUrl: server.baseUrl,
        shims: LINUX_X64_SHIMS
      })
      expect(res2.status).not.toBe(0)
      expect(res2.stderr).toMatch(/unrecognized entry/i)
      expect(statSync(sharedDir).mode & 0o777).toBe(0o755)
      expect(server.requests).toEqual([])

      const customDir = join(sandbox, 'custom-root')
      const customVersions = join(customDir, 'versions')
      mkdirSync(customVersions, { recursive: true })
      chmodSync(customDir, 0o755)
      chmodSync(customVersions, 0o755)

      const res404 = await runInstaller({
        sandbox,
        args: ['--version', 'v9.9.9', '--install-dir', customDir],
        baseUrl: server.baseUrl,
        shims: LINUX_X64_SHIMS
      })
      expect(res404.status).not.toBe(0)
      expect(res404.stderr).toMatch(/404/)
      expect(statSync(customDir).mode & 0o777).toBe(0o755)
      expect(statSync(customVersions).mode & 0o777).toBe(0o755)
    }
  )

  it.skipIf(!isLinux)(
    'normalizes relative --install-dir ./other and /./ paths so repeated runs recognize their own wrapper',
    async () => {
      const sandbox = makeSandbox()
      const v1 = buildFixtureTarball(sandbox, '1.9.0', 'x64')
      const server = await startFixtureServer({
        latestTag: 'v1.9.0',
        releases: { 'v1.9.0': { x64: v1 } }
      })

      const first = await runInstaller({
        sandbox,
        cwd: sandbox,
        args: ['--version', 'v1.9.0', '--install-dir', './other', '--bin-dir', './bin'],
        baseUrl: server.baseUrl,
        shims: LINUX_X64_SHIMS
      })
      expect(first.status, first.stderr).toBe(0)

      const wrapper = join(sandbox, 'bin', 'orca-ide')
      const wrapperBody = readFileSync(wrapper, 'utf8')
      expect(wrapperBody).not.toContain('/./')
      expect(wrapperBody).toContain(join(sandbox, 'other', 'current', 'bin', 'orca-ide'))

      const second = await runInstaller({
        sandbox,
        cwd: sandbox,
        args: ['--version', 'v1.9.0', '--install-dir', './other', '--bin-dir', './bin'],
        baseUrl: server.baseUrl,
        shims: LINUX_X64_SHIMS
      })
      expect(second.status, second.stderr).toBe(0)

      const third = await runInstaller({
        sandbox,
        cwd: sandbox,
        args: [
          '--version',
          'v1.9.0',
          '--install-dir',
          `${sandbox}/./other/`,
          '--bin-dir',
          `${sandbox}/./bin/`
        ],
        baseUrl: server.baseUrl,
        shims: LINUX_X64_SHIMS
      })
      expect(third.status, third.stderr).toBe(0)
      expect(execFileSync(wrapper, ['--version'], { encoding: 'utf8' }).trim()).toBe(
        'orca-ide 1.9.0-x64'
      )
    }
  )

  it.skipIf(!isLinux)(
    'rejects credential-bearing base URL without leaking credentials and enforces wget --https-only',
    async () => {
      const sandbox = makeSandbox()
      const credRes = await runInstaller({
        sandbox,
        baseUrl: 'https://alice:super-secret-token@example.invalid/releases',
        shims: LINUX_X64_SHIMS
      })
      expect(credRes.status).not.toBe(0)
      expect(credRes.stderr).toMatch(/credentials/i)
      expect(credRes.stderr).not.toContain('super-secret-token')
      expect(credRes.stderr).not.toContain('alice')
      expect(credRes.stdout).not.toContain('super-secret-token')

      const noCurlBox = makeSandbox('orca-wget-nocurl-')
      const noCurlBin = join(noCurlBox, 'bin')
      mkdirSync(noCurlBin, { recursive: true })
      const tools =
        'tar sha256sum mktemp chmod mv rm ln mkdir sed grep tr cut head tail wc cat readlink'.split(
          ' '
        )
      for (const tool of tools) {
        const real = spawnSync('which', [tool], { encoding: 'utf8' }).stdout.trim()
        if (real) {
          writeShim(noCurlBin, tool, `exec '${real}' "$@"`)
        }
      }
      for (const [name, body] of Object.entries(LINUX_X64_SHIMS)) {
        writeShim(noCurlBin, name, body)
      }

      writeShim(
        noCurlBin,
        'wget',
        'if [ "${1:-}" = "--help" ]; then echo "Usage: wget"; exit 0; fi; exit 99'
      )
      const badWget = await runInstaller({
        sandbox: noCurlBox,
        baseUrl: 'https://example.invalid/releases',
        pathOverride: noCurlBin
      })
      expect(badWget.status).not.toBe(0)
      expect(badWget.stderr).toMatch(/--https-only/)

      const wgetLog = join(noCurlBox, 'wget-args.log')
      writeShim(
        noCurlBin,
        'wget',
        `if [ "\${1:-}" = "--help" ]; then echo "  --https-only  only follow HTTPS links"; exit 0; fi\nprintf '%s\\n' "$*" >> '${wgetLog}'\nexit 1`
      )
      const spiderWget = await runInstaller({
        sandbox: noCurlBox,
        baseUrl: 'https://example.invalid/releases',
        pathOverride: noCurlBin
      })
      expect(spiderWget.status).not.toBe(0)
      const goodWget = await runInstaller({
        sandbox: noCurlBox,
        args: ['--version', 'v1.9.0'],
        baseUrl: 'https://example.invalid/releases',
        pathOverride: noCurlBin
      })
      expect(goodWget.status).not.toBe(0)
      const loggedCalls = readFileSync(wgetLog, 'utf8').trim().split('\n')
      expect(loggedCalls.length).toBe(2)
      expect(loggedCalls[0]).toContain('--https-only')
      expect(loggedCalls[0]).toContain('--spider')
      expect(loggedCalls[1]).toContain('--https-only')
      expect(loggedCalls[1]).toContain('orca-server-sha256sums.txt')
    }
  )
})
