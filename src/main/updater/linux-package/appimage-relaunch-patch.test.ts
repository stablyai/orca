import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const REPO_ROOT = resolve(import.meta.dirname, '../../../..')
const tempRoots: string[] = []

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function extractWaitForOldProcessScript(): string {
  const patch = readFileSync(
    resolve(REPO_ROOT, 'config/patches/electron-updater@6.8.12.patch'),
    'utf8'
  )
  const match = patch.match(
    /\+ {12}const waitForOldProcess = \[\n([\s\S]*?)\n\+ {12}\]\.join\("\\n"\);/
  )
  if (!match) {
    throw new Error('Could not locate waitForOldProcess in electron-updater patch')
  }
  return match[1]
    .split('\n')
    .map((line) => {
      const literal = line.replace(/^\+\s*/, '').replace(/,\s*$/, '')
      return literal.startsWith("'") ? literal.slice(1, -1) : JSON.parse(literal)
    })
    .join('\n')
}

// Both suites run POSIX shell scripts that only ever execute on Linux installs.
describe.skipIf(process.platform === 'win32')('Linux AppImage relaunch helper patch', () => {
  it('relaunches once the old process is gone, including without procfs', () => {
    // The outer shell plays the old Orca process: it starts the helper with its own pid and exits,
    // so Linux reparents the helper; macOS has no /proc and must relaunch straight away.
    const output = execFileSync(
      '/bin/sh',
      ['-c', '/bin/sh -c "$HELPER" orca-appimage-update "$$" /bin/echo relaunched &'],
      {
        encoding: 'utf8',
        env: { ...process.env, HELPER: extractWaitForOldProcessScript() },
        timeout: 20_000
      }
    )
    expect(output.trim()).toBe('relaunched')
  })

  it.skipIf(process.platform !== 'linux')(
    'closes inherited non-CLOEXEC descriptors without aborting on multi-digit fds when orca-provider-exec is absent',
    () => {
      const root = mkdtempSync(join(tmpdir(), 'orca-appimage-shell-fd-'))
      tempRoots.push(root)
      const leakedLow = join(root, 'profile-lock-low.db')
      const leakedHigh = join(root, 'profile-lock-high.db')
      writeFileSync(leakedLow, 'lock')
      writeFileSync(leakedHigh, 'lock')
      const fdLow = openSync(leakedLow, 'r')
      const fdHigh = openSync(leakedHigh, 'r')
      try {
        const inspect =
          "const fs=require('node:fs');console.log(JSON.stringify(fs.readdirSync('/proc/self/fd').flatMap(f=>{try{return[fs.readlinkSync('/proc/self/fd/'+f)]}catch{return[]}})))"
        // Pass leaked files at fd 3 and fd 12 without FD_CLOEXEC to mirror Chromium descriptors
        // and verify multi-digit fds never abort dash while single-digit fds are closed.
        const stdio: ('ignore' | 'pipe' | number)[] = [
          'ignore',
          'pipe',
          'pipe',
          fdLow,
          'ignore',
          'ignore',
          'ignore',
          'ignore',
          'ignore',
          'ignore',
          'ignore',
          'ignore',
          fdHigh
        ]
        const runWith = (shell: string) =>
          spawnSync(
            shell,
            [
              '-c',
              extractWaitForOldProcessScript(),
              'orca-appimage-update',
              '99999999',
              process.execPath,
              '-e',
              inspect
            ],
            {
              encoding: 'utf8',
              env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
              stdio,
              timeout: 15_000
            }
          )
        const shRes = runWith('/bin/sh')
        expect(shRes.status).toBe(0)
        const shTargets: string[] = JSON.parse(shRes.stdout.trim())
        expect(shTargets).not.toContain(leakedLow)
        if (existsSync('/bin/bash')) {
          const bashRes = runWith('/bin/bash')
          expect(bashRes.status).toBe(0)
          const bashTargets: string[] = JSON.parse(bashRes.stdout.trim())
          expect(bashTargets).not.toContain(leakedLow)
          expect(bashTargets).not.toContain(leakedHigh)
        }
      } finally {
        closeSync(fdLow)
        closeSync(fdHigh)
      }
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'keeps descriptor counts bounded and releases keepalive pipes across repeated AppImageUpdater relaunches',
    () => {
      const root = mkdtempSync(join(tmpdir(), 'orca-appimage-relaunch-loop-'))
      tempRoots.push(root)
      const resourcesDir = join(root, 'resources')
      mkdirSync(join(resourcesDir, 'bin'), { recursive: true })
      const providerExec = join(resourcesDir, 'bin', 'orca-provider-exec')
      execFileSync('cc', [
        '-std=c11',
        '-O2',
        '-pthread',
        resolve(REPO_ROOT, 'native/provider-exec/provider-exec.c'),
        '-o',
        providerExec
      ])

      const logFile = join(root, 'generations.jsonl')
      const appImage = join(root, 'Orca.AppImage')
      const updaterModule = resolve(
        REPO_ROOT,
        'node_modules/electron-updater/out/AppImageUpdater.js'
      )
      const runner = join(root, 'run-gen.cjs')
      writeFileSync(
        runner,
        `
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const gen = Number(process.argv[2])
const root = ${JSON.stringify(root)}
const logFile = ${JSON.stringify(logFile)}
const resourcesDir = ${JSON.stringify(resourcesDir)}
const appImage = ${JSON.stringify(appImage)}
const profileFiles = []
const leakedFromPrevious = []
const pipeInodes = []
for (const entry of fs.readdirSync('/proc/self/fd')) {
  if (Number(entry) <= 2) continue
  try {
    const target = fs.readlinkSync('/proc/self/fd/' + entry)
    if (target.startsWith(root + '/profile-gen-')) {
      profileFiles.push(target)
      if (!target.includes('profile-gen-' + gen + '-')) {
        leakedFromPrevious.push(target)
      }
    } else if (target.startsWith('pipe:') || target.startsWith('socket:')) {
      pipeInodes.push(target)
    }
  } catch {}
}
const keepaliveTarget = gen === 1 ? fs.readlinkSync('/proc/self/fd/3') : null
fs.appendFileSync(logFile, JSON.stringify({
  gen,
  profileFdCount: profileFiles.length,
  leakedFromPrevious,
  keepaliveTarget,
  pipeInodes,
  appdir: process.env.APPDIR ?? null,
  appimage: process.env.APPIMAGE ?? null,
  argv0: process.env.ARGV0 ?? null,
  owd: process.env.OWD ?? null,
  pathHasOldMount: (process.env.PATH || '').includes('/tmp/.mount_orca_old_')
}) + '\\n')
if (gen >= 3) process.exit(0)
const nextInstaller = path.join(root, 'Orca-next-' + gen + '.AppImage')
fs.copyFileSync(appImage, nextInstaller)
fs.chmodSync(nextInstaller, 0o755)
const origLoad = Module._load
Module._load = function(req, parent, isMain) {
  if (req === 'electron') return { app: { commandLine: { getSwitchValue: () => '' } } }
  return origLoad.apply(this, arguments)
}
process.resourcesPath = resourcesDir
process.env.APPIMAGE = appImage
process.env.APPDIR = '/tmp/.mount_orca_old_' + gen
process.env.ARGV0 = appImage
process.env.OWD = root
process.env.PATH = '/tmp/.mount_orca_old_' + gen + '/usr/bin:' + (process.env.PATH || '')
process.env.NODE_CHANNEL_FD = '999'
process.env.NEXT_GEN = String(gen + 1)
const { AppImageUpdater } = require(${JSON.stringify(updaterModule)})
const updater = Object.create(AppImageUpdater.prototype)
updater._logger = { info() {}, warn() {}, error() {} }
updater.emit = () => {}
updater.dispatchError = (e) => { throw e }
Object.defineProperty(updater, 'installerPath', { get: () => nextInstaller })
if (!updater.doInstall({ isSilent: true, isForceRunAfter: true, isAdminRightsRequired: false })) {
  process.exit(2)
}
setTimeout(() => process.exit(0), 100)
`
      )
      // Each generation opens distinct non-CLOEXEC fd numbers (4-5, 6-7, 8-9) so an unpatched
      // relaunch accumulates 2 -> 4 -> 6 open profile files instead of overwriting earlier slots.
      writeFileSync(
        appImage,
        `${[
          '#!/bin/sh',
          'gen=${NEXT_GEN:-1}',
          'case "$gen" in',
          `  1) exec 4>"${root}/profile-gen-1-a.db" 5>"${root}/profile-gen-1-b.db" ;;`,
          `  2) exec 6>"${root}/profile-gen-2-a.db" 7>"${root}/profile-gen-2-b.db" ;;`,
          `  *) exec 8>"${root}/profile-gen-3-a.db" 9>"${root}/profile-gen-3-b.db" ;;`,
          'esac',
          `ELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "${runner}" "$gen"`
        ].join('\n')}\n`
      )
      chmodSync(appImage, 0o755)

      // Outer harness reads the simulated AppImage keepalive pipe (fd 3); gen 2 and gen 3 also
      // assert gen 1's keepalive pipe inode is absent from their /proc/self/fd.
      const keepaliveCheck = execFileSync(
        process.execPath,
        [
          '-e',
          `
const fs = require('node:fs')
const { spawn } = require('node:child_process')
const appImage = ${JSON.stringify(appImage)}
const logFile = ${JSON.stringify(logFile)}
const helper = spawn(appImage, [], {
  stdio: ['ignore', 'ignore', 'ignore', 'pipe']
})
let keepaliveClosed = false
helper.stdio[3].resume()
helper.stdio[3].once('end', () => { keepaliveClosed = true })
const start = Date.now()
const poll = () => {
  const lines = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').trim().split('\\n').filter(Boolean) : []
  if (keepaliveClosed && lines.length >= 3) {
    console.log(JSON.stringify({ keepaliveClosed, records: lines.map(l => JSON.parse(l)) }))
    process.exit(0)
  }
  if (Date.now() - start > 10000) {
    console.log(JSON.stringify({ keepaliveClosed, records: lines.map(l => JSON.parse(l)) }))
    process.exit(1)
  }
  setTimeout(poll, 50)
}
poll()
`
        ],
        { encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 15_000 }
      )
      const parsed: {
        keepaliveClosed: boolean
        records: {
          gen: number
          profileFdCount: number
          leakedFromPrevious: string[]
          keepaliveTarget: string | null
          pipeInodes: string[]
          appdir: string | null
          appimage: string | null
          argv0: string | null
          owd: string | null
          pathHasOldMount: boolean
        }[]
      } = JSON.parse(keepaliveCheck.trim())
      expect(parsed.keepaliveClosed).toBe(true)
      expect(parsed.records.map((r) => r.gen)).toEqual([1, 2, 3])
      expect(parsed.records.map((r) => r.profileFdCount)).toEqual([2, 2, 2])
      const gen1Keepalive = parsed.records[0]?.keepaliveTarget
      expect(gen1Keepalive).toBeTruthy()
      for (const rec of parsed.records.slice(1)) {
        expect(rec.leakedFromPrevious).toEqual([])
        expect(rec.pipeInodes).not.toContain(gen1Keepalive)
        expect(rec.appdir).toBeNull()
        expect(rec.appimage).toBeNull()
        expect(rec.argv0).toBeNull()
        expect(rec.owd).toBeNull()
        expect(rec.pathHasOldMount).toBe(false)
      }
    },
    20_000
  )
})

// The script hardcodes /opt and /usr/bin; rebase them so it runs unprivileged against a scratch tree.
function runAfterInstall(root: string): void {
  const script = readFileSync(
    resolve(REPO_ROOT, 'resources/linux/packaging/after-install.sh'),
    'utf8'
  )
    .replaceAll('/opt/', `${root}/opt/`)
    .replaceAll('/usr/bin/orca-ide', `${root}/usr/bin/orca-ide`)
  execFileSync('bash', ['-c', script], { encoding: 'utf8', stdio: 'pipe' })
}

function installTree(directory: string): void {
  mkdirSync(join(directory, 'resources', 'bin'), { recursive: true })
  writeFileSync(join(directory, 'chrome-sandbox'), '')
  chmodSync(join(directory, 'chrome-sandbox'), 0o755)
  writeFileSync(join(directory, 'resources', 'bin', 'orca-ide'), '#!/bin/sh\n')
  chmodSync(join(directory, 'resources', 'bin', 'orca-ide'), 0o755)
}

function scratchRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'orca-after-install-'))
  tempRoots.push(root)
  mkdirSync(join(root, 'opt'), { recursive: true })
  mkdirSync(join(root, 'usr', 'bin'), { recursive: true })
  return root
}

describe.skipIf(process.platform === 'win32')('Linux after-install.sh packaging script', () => {
  it('never sets setuid or registers the CLI through a symlinked install root', () => {
    const root = scratchRoot()
    const outside = join(root, 'outside')
    installTree(outside)
    symlinkSync(outside, join(root, 'opt', 'Orca'))

    runAfterInstall(root)

    expect(statSync(join(outside, 'chrome-sandbox')).mode & 0o7777).toBe(0o755)
    expect(existsSync(join(root, 'usr', 'bin', 'orca-ide'))).toBe(false)
  })

  it('never registers the CLI through a symlinked resources directory', () => {
    const root = scratchRoot()
    const outside = join(root, 'outside')
    installTree(outside)
    const install = join(root, 'opt', 'Orca')
    mkdirSync(install)
    symlinkSync(join(outside, 'resources'), join(install, 'resources'))

    runAfterInstall(root)

    expect(existsSync(join(root, 'usr', 'bin', 'orca-ide'))).toBe(false)
  })
})
