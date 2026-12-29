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

const LINUX_X64_SHIMS = {
  id: 'if [ "${1:-}" = "-u" ]; then echo 1000; else /usr/bin/id "$@"; fi',
  uname: 'if [ "${1:-}" = "-s" ]; then echo Linux; else echo x86_64; fi',
  getconf: 'echo "glibc 2.39"',
  ldd: 'echo "ldd (GNU libc) 2.39"'
}

const isLinux = process.platform === 'linux'

function makeSandbox(prefix = 'orca-server-installer-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function readVersion(wrapper) {
  return execFileSync(wrapper, ['--version'], { encoding: 'utf8' }).trim()
}

function buildFixtureTarball(sandbox, version, arch, banner = `orca-ide ${version}-${arch}`) {
  const stage = join(sandbox, `tar-stage-${version}-${arch}`)
  const topDir = `orca-server-${version}-linux-${arch}`
  const binDir = join(stage, topDir, 'bin')
  mkdirSync(binDir, { recursive: true })
  writeFileSync(
    join(binDir, 'orca-ide'),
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
  return { baseUrl: `http://127.0.0.1:${server.address().port}/releases`, requests }
}

function writeShim(dir, name, body) {
  const file = join(dir, name)
  writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  chmodSync(file, 0o755)
}

function runSh(sandbox, baseUrl, args = [], opts = {}) {
  const { shims = LINUX_X64_SHIMS, extraEnv = {}, cwd, pathOverride } = opts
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
    child.stdout.on('data', (c) => (stdout += c.toString('utf8')))
    child.stderr.on('data', (c) => (stderr += c.toString('utf8')))
    child.on('error', rejectRun)
    child.on('close', (status) => resolveRun({ status, stdout, stderr, home, xdgData }))
  })
}

function makeNoCurlBin(sandbox) {
  const dir = join(sandbox, 'bin')
  mkdirSync(dir, { recursive: true })
  const tools =
    'tar gzip sha256sum mktemp chmod mv rm ln mkdir sed grep tr cut head tail wc cat readlink'.split(
      ' '
    )
  for (const tool of tools) {
    const real = spawnSync('which', [tool], { encoding: 'utf8' }).stdout.trim()
    if (real) {
      writeShim(dir, tool, `exec '${real}' "$@"`)
    }
  }
  for (const [name, body] of Object.entries(LINUX_X64_SHIMS)) {
    writeShim(dir, name, body)
  }
  return dir
}

function makeWgetShim(logFile, cases) {
  return `if [ "\${1:-}" = "--help" ]; then echo "  --max-redirect=NUMBER  maximum redirections allowed"; exit 0; fi
printf '%s\\n' "$*" >> '${logFile}'
out="" url=""
while [ "$#" -gt 0 ]; do
  case "$1" in -O) out="$2"; shift 2 ;; https://* | http://*) url="$1"; shift ;; *) shift ;; esac
done
case "$url" in
${cases}
  *) printf '  HTTP/1.1 500 Unexpected\\r\\n' >&2; exit 8 ;;
esac`
}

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

      const result = await runSh(sandbox, server.baseUrl)
      expect(result.status, result.stderr).toBe(0)

      const installRoot = join(result.xdgData, 'orca-server')
      const currentLink = join(installRoot, 'current')
      const wrapper = join(result.home, '.local', 'bin', 'orca-ide')
      expect(lstatSync(currentLink).isSymbolicLink()).toBe(true)
      expect(readlinkSync(currentLink)).toBe('versions/1.9.0')
      expect(statSync(installRoot).mode & 0o777).toBe(0o700)
      expect(existsSync(join(installRoot, 'versions', '1.9.0', 'bin', 'orca-ide'))).toBe(true)
      expect(
        readdirSync(join(installRoot, 'versions')).filter((n) => n.startsWith('.staging-'))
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
      expect(readVersion(wrapper)).toBe('orca-ide 1.9.0-x64')
    }
  )

  it.skipIf(!isLinux)('installs arm64 for an explicit --version', async () => {
    const sandbox = makeSandbox()
    const arm64 = buildFixtureTarball(sandbox, '1.9.2', 'arm64')
    const server = await startFixtureServer({
      latestTag: 'v1.9.0',
      releases: { 'v1.9.2': { arm64 } }
    })

    const result = await runSh(sandbox, server.baseUrl, ['--version', 'v1.9.2'], {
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
    expect(readVersion(join(result.home, '.local', 'bin', 'orca-ide'))).toBe('orca-ide 1.9.2-arm64')
  })

  it.skipIf(!isLinux)('refuses to extract when SHA-256 checksum mismatches', async () => {
    const sandbox = makeSandbox()
    const x64 = buildFixtureTarball(sandbox, '1.9.0', 'x64')
    const server = await startFixtureServer({
      latestTag: 'v1.9.0',
      releases: { 'v1.9.0': { x64 } },
      checksumOverride: `${'0'.repeat(64)}  orca-server-linux-x64.tar.gz\n`
    })

    const result = await runSh(sandbox, server.baseUrl, ['--version', 'v1.9.0'])
    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(/SHA-256 mismatch/i)
    const installRoot = join(result.xdgData, 'orca-server')
    expect(existsSync(join(installRoot, 'versions', '1.9.0'))).toBe(false)
    expect(existsSync(join(result.home, '.local', 'bin', 'orca-ide'))).toBe(false)
    expect(existsSync(join(installRoot, 'versions'))).toBe(false)
  })

  it.skipIf(!isLinux)('refuses to run as root before making network calls', async () => {
    const server = await startFixtureServer({ latestTag: 'v1.9.0', releases: {} })
    const result = await runSh(makeSandbox(), server.baseUrl, [], {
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
      const muslRes = await runSh(makeSandbox('orca-musl-'), server.baseUrl, [], {
        shims: { ...LINUX_X64_SHIMS, ldd: 'echo "musl libc (x86_64)" >&2; exit 1' }
      })
      expect(muslRes.status).not.toBe(0)
      expect(muslRes.stderr).toMatch(/musl/i)
      expect(muslRes.stderr).toMatch(/2\.28/)

      const oldGlibcRes = await runSh(makeSandbox('orca-oldglibc-'), server.baseUrl, [], {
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

    const result = await runSh(sandbox, server.baseUrl, ['--version', 'v1.9.0'])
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

    const first = await runSh(sandbox, server.baseUrl, ['--version', 'v1.9.0'])
    expect(first.status, first.stderr).toBe(0)
    const requestsAfterFirst = server.requests.length
    const rerun = await runSh(sandbox, server.baseUrl, ['--version', 'v1.9.0'])
    expect(rerun.status, rerun.stderr).toBe(0)
    expect(server.requests.length).toBe(requestsAfterFirst)

    const upgrade = await runSh(sandbox, server.baseUrl, ['--version', 'v1.9.1'])
    expect(upgrade.status, upgrade.stderr).toBe(0)
    const installRoot = join(upgrade.xdgData, 'orca-server')
    expect(readlinkSync(join(installRoot, 'current'))).toBe('versions/1.9.1')
    expect(readVersion(join(upgrade.home, '.local', 'bin', 'orca-ide'))).toBe('orca-ide 1.9.1-x64')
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

      const initial = await runSh(sandbox, server.baseUrl, ['--version', 'v1.9.0'])
      expect(initial.status, initial.stderr).toBe(0)
      const installRoot = join(initial.xdgData, 'orca-server')
      const wrapper = join(initial.home, '.local', 'bin', 'orca-ide')
      rmSync(join(installRoot, 'versions', '1.9.0', '.install-complete'))

      const failedPromote = await runSh(sandbox, server.baseUrl, ['--version', 'v1.9.0'], {
        shims: { ...LINUX_X64_SHIMS, mv: 'exit 1' }
      })
      expect(failedPromote.status).not.toBe(0)
      expect(readlinkSync(join(installRoot, 'current'))).toBe('versions/1.9.0')
      expect(readVersion(wrapper)).toBe('orca-ide 1.9.0-x64')
      expect(
        readdirSync(join(installRoot, 'versions')).filter((n) => n.startsWith('.staging-'))
      ).toEqual([])

      rmSync(join(sandbox, 'shims', 'mv'))
      const reinstalled = await runSh(sandbox, server.baseUrl, ['--version', 'v1.9.0'])
      expect(reinstalled.status, reinstalled.stderr).toBe(0)
      expect(readlinkSync(join(installRoot, 'current'))).toMatch(/^versions\/1\.9\.0-/)
      expect(existsSync(join(installRoot, 'versions', '1.9.0', 'bin', 'orca-ide'))).toBe(true)
      expect(readVersion(wrapper)).toBe('orca-ide 1.9.0-x64')

      const reqCount = server.requests.length
      const idempotent = await runSh(sandbox, server.baseUrl, ['--version', 'v1.9.0'])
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

      const res1 = await runSh(sandbox, server.baseUrl, [
        '--version',
        'v1.2.3',
        '--install-dir',
        dirWithVersions
      ])
      expect(res1.status).not.toBe(0)
      expect(res1.stderr).toMatch(/not a recognized Orca Server installation/i)
      expect(readFileSync(userFile, 'utf8')).toBe('keep-me\n')
      expect(statSync(dirWithVersions).mode & 0o777).toBe(0o755)
      expect(statSync(join(dirWithVersions, 'versions')).mode & 0o777).toBe(0o755)

      const sharedDir = join(sandbox, 'shared-project')
      mkdirSync(sharedDir, { recursive: true })
      writeFileSync(join(sharedDir, 'README.md'), '# project\n')
      chmodSync(sharedDir, 0o755)
      const res2 = await runSh(sandbox, server.baseUrl, [
        '--version',
        'v1.9.0',
        '--install-dir',
        sharedDir
      ])
      expect(res2.status).not.toBe(0)
      expect(res2.stderr).toMatch(/unrecognized entry/i)
      expect(statSync(sharedDir).mode & 0o777).toBe(0o755)
      expect(server.requests).toEqual([])

      const customDir = join(sandbox, 'custom-root')
      const customVersions = join(customDir, 'versions')
      mkdirSync(customVersions, { recursive: true })
      chmodSync(customDir, 0o755)
      chmodSync(customVersions, 0o755)
      const res404 = await runSh(sandbox, server.baseUrl, [
        '--version',
        'v9.9.9',
        '--install-dir',
        customDir
      ])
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
      const relArgs = ['--version', 'v1.9.0', '--install-dir', './other', '--bin-dir', './bin']

      const first = await runSh(sandbox, server.baseUrl, relArgs, { cwd: sandbox })
      expect(first.status, first.stderr).toBe(0)
      const wrapper = join(sandbox, 'bin', 'orca-ide')
      const wrapperBody = readFileSync(wrapper, 'utf8')
      expect(wrapperBody).not.toContain('/./')
      expect(wrapperBody).toContain(join(sandbox, 'other', 'current', 'bin', 'orca-ide'))

      const second = await runSh(sandbox, server.baseUrl, relArgs, { cwd: sandbox })
      expect(second.status, second.stderr).toBe(0)
      const third = await runSh(
        sandbox,
        server.baseUrl,
        [
          '--version',
          'v1.9.0',
          '--install-dir',
          `${sandbox}/./other/`,
          '--bin-dir',
          `${sandbox}/./bin/`
        ],
        { cwd: sandbox }
      )
      expect(third.status, third.stderr).toBe(0)
      expect(readVersion(wrapper)).toBe('orca-ide 1.9.0-x64')
    }
  )

  it.skipIf(!isLinux)(
    'allows nested --bin-dir inside --install-dir on rerun while still refusing foreign files',
    async () => {
      const sandbox = makeSandbox()
      const v1 = buildFixtureTarball(sandbox, '1.2.3', 'x64')
      const server = await startFixtureServer({
        latestTag: 'v1.2.3',
        releases: { 'v1.2.3': { x64: v1 } }
      })
      const args = [
        '--version',
        'v1.2.3',
        '--install-dir',
        './dedicated',
        '--bin-dir',
        './dedicated/bin'
      ]

      const first = await runSh(sandbox, server.baseUrl, args, { cwd: sandbox })
      expect(first.status, first.stderr).toBe(0)
      const requestsAfterFirst = server.requests.length
      const second = await runSh(sandbox, server.baseUrl, args, { cwd: sandbox })
      expect(second.status, second.stderr).toBe(0)
      expect(server.requests.length).toBe(requestsAfterFirst)
      expect(readVersion(join(sandbox, 'dedicated', 'bin', 'orca-ide'))).toBe('orca-ide 1.2.3-x64')

      const foreignFile = join(sandbox, 'dedicated', 'bin', 'other-tool')
      writeFileSync(foreignFile, '#!/bin/sh\necho keep\n', { mode: 0o755 })
      const withForeign = await runSh(sandbox, server.baseUrl, args, { cwd: sandbox })
      expect(withForeign.status).not.toBe(0)
      expect(withForeign.stderr).toMatch(/unrecognized entry 'other-tool'/i)
      expect(readFileSync(foreignFile, 'utf8')).toBe('#!/bin/sh\necho keep\n')
      expect(server.requests.length).toBe(requestsAfterFirst)

      rmSync(foreignFile)
      const collision = await runSh(
        sandbox,
        server.baseUrl,
        [
          '--version',
          'v1.2.3',
          '--install-dir',
          './dedicated',
          '--bin-dir',
          './dedicated/current/bin'
        ],
        { cwd: sandbox }
      )
      expect(collision.status).not.toBe(0)
      expect(collision.stderr).toMatch(/managed Orca Server path/i)
    }
  )

  it.skipIf(!isLinux)(
    'rejects credential-bearing base URL without leaking credentials and enforces per-hop HTTPS redirects in wget',
    async () => {
      const credRes = await runSh(
        makeSandbox(),
        'https://alice:super-secret-token@example.invalid/releases'
      )
      expect(credRes.status).not.toBe(0)
      expect(credRes.stderr).toMatch(/credentials/i)
      expect(credRes.stderr).not.toContain('super-secret-token')
      expect(credRes.stderr).not.toContain('alice')
      expect(credRes.stdout).not.toContain('super-secret-token')

      const noCurlBox = makeSandbox('orca-wget-nocurl-')
      const noCurlBin = makeNoCurlBin(noCurlBox)
      const wgetOpts = { shims: {}, pathOverride: noCurlBin }
      writeShim(
        noCurlBin,
        'wget',
        'if [ "${1:-}" = "--help" ]; then echo "Usage: wget"; exit 0; fi; exit 99'
      )
      const badWget = await runSh(noCurlBox, 'https://example.invalid/releases', [], wgetOpts)
      expect(badWget.status).not.toBe(0)
      expect(badWget.stderr).toMatch(/--max-redirect/)

      const v1 = buildFixtureTarball(noCurlBox, '1.9.0', 'x64')
      const sumsFile = join(noCurlBox, 'fixture-sums.txt')
      const archiveFile = join(noCurlBox, 'fixture-archive.tar.gz')
      writeFileSync(sumsFile, `${v1.sha256}  ${v1.archiveName}\n`)
      writeFileSync(archiveFile, v1.bytes)

      const downgradeLog = join(noCurlBox, 'wget-downgrade.log')
      writeShim(
        noCurlBin,
        'wget',
        makeWgetShim(
          downgradeLog,
          `  */releases/latest) printf '  HTTP/1.1 302 Found\\r\\n  Location: http://insecure.example/releases/tag/v1.9.0\\r\\n' >&2; exit 8 ;;
  */orca-server-sha256sums.txt) printf '  HTTP/1.1 200 OK\\r\\n' >&2; cat '${sumsFile}' > "$out"; exit 0 ;;
  */orca-server-linux-x64.tar.gz) printf '  HTTP/1.1 302 Found\\r\\n  Location: http://insecure.example/orca.tar.gz\\r\\n' >&2; exit 8 ;;`
        )
      )
      const latestDowngrade = await runSh(
        noCurlBox,
        'https://example.invalid/releases',
        [],
        wgetOpts
      )
      expect(latestDowngrade.status).not.toBe(0)
      expect(latestDowngrade.stderr).toMatch(/non-HTTPS redirect/i)

      const archiveDowngrade = await runSh(
        noCurlBox,
        'https://example.invalid/releases',
        ['--version', 'v1.9.0'],
        wgetOpts
      )
      expect(archiveDowngrade.status).not.toBe(0)
      expect(archiveDowngrade.stderr).toMatch(/non-HTTPS redirect/i)
      const downgradeCalls = readFileSync(downgradeLog, 'utf8').trim().split('\n')
      expect(downgradeCalls.length).toBe(3)
      expect(downgradeCalls.every((c) => c.includes('--max-redirect=0'))).toBe(true)
      expect(downgradeCalls.join('\n')).not.toContain('http://insecure.example/')

      const okLog = join(noCurlBox, 'wget-ok.log')
      writeShim(
        noCurlBin,
        'wget',
        makeWgetShim(
          okLog,
          `  https://example.invalid/releases/latest) printf '  HTTP/1.1 302 Found\\r\\n  Location: /releases/tag/v1.9.0\\r\\n' >&2; exit 8 ;;
  https://example.invalid/releases/tag/v1.9.0) printf '  HTTP/1.1 200 OK\\r\\n' >&2; exit 0 ;;
  https://example.invalid/releases/download/v1.9.0/orca-server-sha256sums.txt) printf '  HTTP/1.1 302 Found\\r\\n  Location: https://cdn.example.invalid/sums.txt\\r\\n' >&2; exit 8 ;;
  https://cdn.example.invalid/sums.txt) printf '  HTTP/1.1 200 OK\\r\\n' >&2; cat '${sumsFile}' > "$out"; exit 0 ;;
  https://example.invalid/releases/download/v1.9.0/orca-server-linux-x64.tar.gz) printf '  HTTP/1.1 302 Found\\r\\n  Location: https://cdn.example.invalid/orca.tar.gz\\r\\n' >&2; exit 8 ;;
  https://cdn.example.invalid/orca.tar.gz) printf '  HTTP/1.1 200 OK\\r\\n' >&2; cat '${archiveFile}' > "$out"; exit 0 ;;`
        )
      )
      const okInstall = await runSh(noCurlBox, 'https://example.invalid/releases', [], wgetOpts)
      expect(okInstall.status, okInstall.stderr).toBe(0)
      const okCalls = readFileSync(okLog, 'utf8').trim().split('\n')
      expect(okCalls.length).toBe(6)
      expect(okCalls.every((c) => c.includes('--max-redirect=0'))).toBe(true)
      expect(okCalls[1]).toContain('https://example.invalid/releases/tag/v1.9.0')
      expect(okCalls[3]).toContain('https://cdn.example.invalid/sums.txt')
      expect(okCalls[5]).toContain('https://cdn.example.invalid/orca.tar.gz')
      expect(readVersion(join(okInstall.home, '.local', 'bin', 'orca-ide'))).toBe(
        'orca-ide 1.9.0-x64'
      )
    }
  )
})
