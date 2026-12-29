import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

export const SCRIPT = resolve(import.meta.dirname, 'install-orca-server.sh')
export const isLinux = process.platform === 'linux'

export const LINUX_X64_SHIMS = {
  id: 'if [ "${1:-}" = "-u" ]; then echo 1000; else /usr/bin/id "$@"; fi',
  uname: 'if [ "${1:-}" = "-s" ]; then echo Linux; else echo x86_64; fi',
  getconf: 'echo "glibc 2.39"',
  ldd: 'echo "ldd (GNU libc) 2.39"'
}

const dirs = []
const servers = []

export async function cleanupFixtures() {
  for (const server of servers.splice(0)) {
    await new Promise((done) => server.close(done))
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
}

export function makeSandbox(prefix = 'orca-server-installer-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

export function readVersion(wrapper) {
  return execFileSync(wrapper, ['--version'], { encoding: 'utf8' }).trim()
}

export function buildFixtureTarball(
  sandbox,
  version,
  arch,
  banner = `orca-ide ${version}-${arch}`
) {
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

export async function startFixtureServer({
  latestTag,
  releases,
  checksumOverride = null,
  prefix = '/releases',
  archiveBarrierCount = 1
}) {
  const requests = []
  const pendingArchives = []
  const server = createServer((req, res) => {
    const url = req.url ?? '/'
    requests.push(`${req.method} ${url}`)
    if (url === `${prefix}/latest`) {
      res.writeHead(302, { Location: `${prefix}/tag/${latestTag}` })
      res.end()
      return
    }
    if (url === `${prefix}/tag/${latestTag}`) {
      res.writeHead(200)
      res.end()
      return
    }
    if (url.startsWith(`${prefix}/download/`)) {
      const rest = url.slice(`${prefix}/download/`.length)
      const match = /^([^/]+)\/([^/]+)$/.exec(rest)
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
          const sendArtifact = () => {
            res.writeHead(200, { 'Content-Type': 'application/gzip' })
            res.end(artifact.bytes)
          }
          if (archiveBarrierCount > 1) {
            pendingArchives.push(sendArtifact)
            if (pendingArchives.length >= archiveBarrierCount) {
              for (const send of pendingArchives.splice(0)) {
                send()
              }
            }
          } else {
            sendArtifact()
          }
          return
        }
      }
    }
    res.writeHead(404)
    res.end('not found')
  })
  servers.push(server)
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  return { baseUrl: `http://127.0.0.1:${server.address().port}${prefix}`, requests }
}

export async function startX64FixtureServer(sandbox, versions, opts = {}) {
  const releases = Object.fromEntries(
    versions.map((ver) => [`v${ver}`, { x64: buildFixtureTarball(sandbox, ver, 'x64') }])
  )
  return startFixtureServer({
    latestTag: `v${versions.at(-1)}`,
    releases,
    ...opts
  })
}

export function writeShim(dir, name, body) {
  const file = join(dir, name)
  writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  chmodSync(file, 0o755)
}

export function spawnSh(sandbox, baseUrl, args = [], opts = {}) {
  const { shims = LINUX_X64_SHIMS, extraEnv = {}, cwd, pathOverride, detached = false } = opts
  const home = join(sandbox, 'home')
  const xdgData = join(sandbox, 'xdg-data')
  const shimDir = join(sandbox, 'shims')
  mkdirSync(home, { recursive: true })
  mkdirSync(xdgData, { recursive: true })
  mkdirSync(shimDir, { recursive: true })
  for (const [name, body] of Object.entries(shims)) {
    writeShim(shimDir, name, body)
  }
  const child = spawn('/bin/sh', [SCRIPT, ...args], {
    cwd,
    detached,
    env: {
      HOME: home,
      XDG_DATA_HOME: xdgData,
      PATH: pathOverride ?? `${shimDir}:/usr/bin:/bin`,
      ORCA_RELEASE_BASE_URL: baseUrl,
      ...extraEnv
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  return { child, home, xdgData }
}

export function runSh(sandbox, baseUrl, args = [], opts = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const { child, home, xdgData } = spawnSh(sandbox, baseUrl, args, opts)
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (c) => (stdout += c.toString('utf8')))
    child.stderr.on('data', (c) => (stderr += c.toString('utf8')))
    child.on('error', rejectRun)
    child.on('close', (status) => resolveRun({ status, stdout, stderr, home, xdgData }))
  })
}

export function makeNoCurlBin(sandbox) {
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

export function makeLnCollisionShims(preLnBody) {
  const realLn = spawnSync('which', ['ln'], { encoding: 'utf8' }).stdout.trim()
  return {
    ...LINUX_X64_SHIMS,
    ln: `if [ "$#" -eq 2 ] && [ "\${2##*/}" = "orca-ide" ]; then\n  (${preLnBody})\nelif [ "$#" -eq 3 ] && [ "$1" = "-T" ] && [ "\${3##*/}" = "orca-ide" ]; then\n  (shift; ${preLnBody})\nfi\nexec '${realLn}' "$@"`
  }
}

export function makeMvCollisionShims(preMvBody) {
  const realMv = spawnSync('which', ['mv'], { encoding: 'utf8' }).stdout.trim()
  return {
    ...LINUX_X64_SHIMS,
    mv: `case "$#" in\n  3) if [ "\${3##*/}" = "orca-ide" ]; then (shift; ${preMvBody}); fi ;;\n  4) if [ "\${4##*/}" = "orca-ide" ]; then (shift 2; ${preMvBody}); fi ;;\nesac\nexec '${realMv}' "$@"`
  }
}

export function waitForClose(child) {
  return new Promise((resolveExit, rejectExit) => {
    child.on('error', rejectExit)
    child.on('close', (status, signal) => resolveExit({ status, signal }))
  })
}

export function makeWgetShim(logFile, cases) {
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
