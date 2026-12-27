// Does a paired client's runtime read start a stopped WSL distro with the bridge offline?
// Usage on a hosted Windows runner: node stopped-distro-reads.probe.cjs <distro>. Synthetic data only.
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { setAppEnvironment, type AppEnvironment } from '../../orca/src/shared/app-lifecycle/app-environment'
import { requireRuntimeReadFileProvider } from '../../orca/src/main/runtime/files/file-target'
import { canonicalTrustedFloatingTerminalCwd } from '../../orca/src/main/persistence/restoring-sessions/floating-workspace-normalization'
import { resolveLocalFileRequestPath } from '../../orca/src/main/filesystem/access/local-file-access-resolution'
import { RuntimeFileReads } from '../../orca/src/main/runtime/files/file-reads'
import { RuntimeTerminalArtifacts } from '../../orca/src/main/runtime/terminal/artifacts/terminal-artifacts'
import type { RuntimeStore } from '../../orca/src/main/runtime/construction/runtime-store-contract'
import { checkedFloatingTerminalStartCwd, resolveFloatingTerminalCwd } from '../../orca/src/main/workspaces/paths/floating-workspace-directory'
import { guardWslUncPathAccess } from '../../orca/src/main/wsl/filesystem/wsl-unc-access-gate'
import {
  noteWslBridgeOffline,
  setWslBridgeOfflineProjectRoots,
  wslBridgeOffline
} from '../../orca/src/main/wsl/host-lifecycle/wsl-bridge-offline'

const win = process.platform === 'win32'
const distro = process.argv[2] ?? ''
if (win && !/^[\w.-]+$/.test(distro)) {
  throw new Error('usage: node stopped-distro-reads.probe.cjs <distro>')
}
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))
// Allow list: the runner's environment may hold secrets.
const env = Object.fromEntries(
  ['SystemRoot', 'windir', 'PATH', 'Path', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA']
    .flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : []))
    .concat([['WSL_UTF8', '1']])
)
function wsl(...args: string[]): string {
  try {
    return execFileSync('wsl.exe', args, { env, encoding: 'utf8', timeout: 60_000, stdio: 'pipe' })
  } catch (error) {
    // `--list --running` exits non-zero when nothing runs.
    const stdout = error && typeof error === 'object' && 'stdout' in error ? error.stdout : ''
    if (args[0] === '--list') {
      return String(stdout)
    }
    throw error
  }
}
const running = (): boolean =>
  win &&
  wsl('--list', '--running', '--quiet')
    .replaceAll('\0', '')
    .split(/\r?\n/)
    .some((line) => line.trim().toLowerCase() === distro.toLowerCase())

const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'orca-stopped-reads-')))
const linuxDir = '/home/orca-probe'
const share = win ? `\\\\wsl.localhost\\${distro}\\home\\orca-probe` : scratch
const file = join(share, 'note.txt')
const project = join(scratch, 'project')

async function main(): Promise<void> {
  if (win) {
    wsl('-d', distro, '-u', 'root', '--', 'sh', '-c', `mkdir -p ${linuxDir} && echo hello > ${linuxDir}/note.txt && chmod -R a+rX ${linuxDir}`)
  } else {
    execFileSync('sh', ['-c', 'echo hello > "$1"', 'sh', file], { env: { PATH: '/usr/bin:/bin' } })
  }
  execFileSync(process.execPath, ['-e', 'require("fs").mkdirSync(process.argv[1])', project], { env })
  symlinkSync(share, join(project, 'link'), 'dir')
  writeFileSync(join(project, 'style.css'), 'a{}')
  if (!(await readFile(file, 'utf8')).startsWith('hello')) {
    throw new Error('setup: the synthetic file is not readable over the share')
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reads use only app paths.
  setAppEnvironment({
    getPath: (name: string) => (name === 'home' ? homedir() : scratch)
  } as unknown as AppEnvironment)
  const settings = { floatingTerminalCwd: share, floatingTerminalTrustedCwds: [share] }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: path checks read only the catalog.
  const store = {
    getSettings: () => settings,
    getRepos: () => [{ id: 'r', path: project, displayName: 'project', addedAt: 0, badgeColor: '' }],
    getProjects: () => [],
    getProjectGroups: () => [],
    getFolderWorkspaces: () => [],
    getAllWorktreeMeta: () => ({})
  } as unknown as RuntimeStore
  setWslBridgeOfflineProjectRoots(() => [])
  noteWslBridgeOffline(true)
  const settingsFor = (followSymlinks: boolean) =>
    requireRuntimeReadFileProvider({ executionHostId: 'local' }, { requireStore: () => store }).readDir(
      project,
      { followSymlinks }
    )
  const provider = requireRuntimeReadFileProvider(
    { executionHostId: 'local' },
    { requireStore: () => store }
  )
  const artifacts = new RuntimeTerminalArtifacts({
    resolveRuntimeFileTarget: async () => ({ worktree: { id: 'w' }, executionHostId: 'local' })
  })

  const reads = new RuntimeFileReads({
    requireStore: () => store,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reads use only these members.
    resolveRuntimeFileTarget: async () =>
      ({ worktree: { id: 'w', path: project }, executionHostId: 'local' }) as never
  })

  const cases: { name: string; expect: 'starts' | 'stays stopped'; run: () => Promise<unknown> }[] = [
    { name: 'control: nothing', expect: 'stays stopped', run: async () => 'idle' },
    { name: 'control: plain stat of the share', expect: 'starts', run: () => stat(file) },
    {
      name: 'control: the guard desktop reads use',
      expect: 'stays stopped',
      run: () => guardWslUncPathAccess(file, () => stat(file))
    },
    {
      name: 'A restored tab or phone preview of a host file (files.resolveTerminalPath)',
      expect: 'stays stopped',
      run: () => artifacts.resolveAbsoluteFileGrant({ worktreeId: 'w', absolutePath: file, forSave: false })
    },
    {
      name: 'B floating workspace folder in the distro (any files.* on it)',
      expect: 'stays stopped',
      run: () => resolveFloatingTerminalCwd(store, { path: share })
    },
    {
      name: 'C link in a C: project, folder opened (files.readDir)',
      expect: 'stays stopped',
      run: () => provider.readDir(join(project, 'link'))
    },
    {
      name: 'D same project, parent listed, follow-links setting on',
      expect: 'stays stopped',
      run: () => settingsFor(true)
    },
    {
      name: 'E same project, parent listed, follow-links setting off',
      expect: 'stays stopped',
      run: () => settingsFor(false)
    },
    {
      name: 'F app start: saved floating folder is normalized',
      expect: 'stays stopped',
      run: async () => canonicalTrustedFloatingTerminalCwd(share, [share], homedir())
    },
    {
      name: 'G read through a grant given while it ran',
      expect: 'stays stopped',
      run: () =>
        artifacts.readTerminalArtifactFile('w', grantId, granted.absolutePath ?? file, undefined, false)
    },
    {
      name: 'H desktop, no click: file behind the link in a C: project',
      expect: 'stays stopped',
      run: () => {
        const linked = join(project, 'link', 'note.txt')
        return guardWslUncPathAccess(linked, () => resolveLocalFileRequestPath(linked, undefined, store))
      }
    },
    {
      name: 'I new floating terminal after a stopped answer: the folder is checked at its start',
      expect: 'starts',
      run: async () => {
        const answer = await resolveFloatingTerminalCwd(store, { path: share })
        const cwd = await checkedFloatingTerminalStartCwd(settings, answer, true)
        if (cwd !== share) {
          throw new Error('checked folder differs')
        }
      }
    },
    {
      name: 'J page preview: the asset is on C:, its page is behind the link',
      expect: 'stays stopped',
      run: () => reads.readDocPreviewFile('w', 'style.css', 'link/page.html', null, [''])
    },
    {
      name: 'K save from a paired computer: its first read, a user act',
      expect: 'starts',
      run: () =>
        artifacts.readTerminalArtifactFile('w', grantId, granted.absolutePath ?? file, undefined, true)
    },
    {
      name: 'L save from a paired computer: asking for a new permission first',
      expect: 'starts',
      run: () => artifacts.resolveAbsoluteFileGrant({ worktreeId: 'w', absolutePath: file, forSave: true })
    },
    {
      name: 'M save from a phone: its first read, through the link',
      expect: 'starts',
      run: () => reads.readMobileFile('w', 'link/note.txt', { forSave: true })
    },
    {
      name: 'N older client: a file outside every workspace, as on main',
      expect: 'starts',
      run: () => artifacts.readTerminalArtifactFile('w', grantId, granted.absolutePath ?? file)
    }
  ]

  const granted = await artifacts.resolveAbsoluteFileGrant({ worktreeId: 'w', absolutePath: file })
  const grantId = granted.openTarget?.kind === 'absolute-file' ? granted.openTarget.grantId : ''
  let invalid = 0
  for (const probe of cases) {
    if (win) {
      wsl('--terminate', distro)
      await sleep(5_000)
      if (running()) {
        invalid++
        console.log(JSON.stringify({ case: probe.name, result: 'INVALID: distro would not stay stopped' }))
        continue
      }
    }
    const outcome = await Promise.race([
      probe.run().then(
        () => 'read ok',
        (error: unknown) => `refused: ${error instanceof Error ? error.name : 'error'}`
      ),
      sleep(60_000).then(() => 'timed out')
    ])
    let started = false
    for (let i = 0; win && i < 10 && !started; i++) {
      started = running()
      await sleep(500)
    }
    const result = started ? 'starts' : 'stays stopped'
    if (win && probe.expect !== result) {
      invalid++
    }
    console.log(JSON.stringify({ case: probe.name, expect: probe.expect, result: win ? result : 'not Windows', outcome }))
  }
  // The same reads must work while the distro runs, soon after it starts outside Orca.
  const keepAlive = win ? spawn('wsl.exe', ['-d', distro, '--', 'sleep', '300'], { env, stdio: 'ignore' }) : null
  for (const probe of cases.filter(({ name }) => /^[A-IK-N] /.test(name))) {
    const startedAt = Date.now()
    let outcome = ''
    do {
      outcome = await probe.run().then(
        () => 'read ok',
        (error: unknown) => `refused: ${error instanceof Error ? error.message : 'error'}`
      )
      await sleep(outcome === 'read ok' ? 0 : 2_000)
    } while (outcome !== 'read ok' && Date.now() - startedAt < 75_000)
    if (outcome !== 'read ok') {
      invalid++
    }
    console.log(JSON.stringify({ case: `running: ${probe.name}`, outcome, afterMs: Date.now() - startedAt }))
  }
  const check = (name: string, ok: boolean, detail: object): void => {
    if (win && !ok) {
      invalid++
    }
    console.log(JSON.stringify({ check: name, ok, ...detail }))
  }
  const gone = join(share, 'gone')
  const replaced = await checkedFloatingTerminalStartCwd({ ...settings, floatingTerminalCwd: gone }, gone, true)
  check('missing floating folder falls back to the default folder at terminal start', replaced === join(scratch, 'floating-workspace'), {})

  // A link loop must fail like a plain realpath does.
  symlinkSync(join(project, 'loop-b'), join(project, 'loop-a'), 'dir')
  symlinkSync(join(project, 'loop-a'), join(project, 'loop-b'), 'dir')
  const loop = join(project, 'loop-a')
  const codeOf = (error: unknown) => (error && typeof error === 'object' && 'code' in error ? error.code : 'none')
  const plain = await realpath(loop).then(() => 'ok', codeOf)
  const guarded = await guardWslUncPathAccess(loop, () => resolveLocalFileRequestPath(loop, undefined, store)).then(() => 'ok', codeOf)
  check('link loop: same error as realpath', plain === guarded, { plain, guarded })

  // Cost on a plain C: folder: the same read with and without the link walk.
  let deep = project
  for (let level = 0; level < 8; level++) {
    deep = join(deep, `d${level}`)
  }
  mkdirSync(deep, { recursive: true })
  const files = Array.from({ length: 500 }, (_, index) => join(deep, `f${index}.txt`))
  files.forEach((path) => writeFileSync(path, 'x'))
  const time = async (read: (path: string) => Promise<unknown>) => {
    const startedAt = performance.now()
    for (const path of files) {
      await read(path)
    }
    return Number(((performance.now() - startedAt) / files.length).toFixed(3))
  }
  const resolvePath = (path: string) => resolveLocalFileRequestPath(path, undefined, store)
  const guardedRead = (path: string) => guardWslUncPathAccess(path, () => resolvePath(path))
  await time(resolvePath)
  const withoutWalk = await time(resolvePath)
  const firstRead = await time(guardedRead)
  const repeated = await time(guardedRead)
  check('cost per file in ms', true, { withoutWalk, firstRead, repeated })
  keepAlive?.kill()
  console.log(JSON.stringify({ bridgeOffline: wslBridgeOffline(), controlsHold: win ? invalid === 0 : 'not Windows' }))
  process.exitCode = invalid ? 1 : 0
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'probe failed')
    process.exitCode = 2
  })
  .finally(() => {
    // The link first: a recursive delete must never follow it into the distro.
    for (const name of ['link', 'loop-a', 'loop-b']) {
      rmSync(join(project, name), { force: true })
    }
    rmSync(scratch, { recursive: true, force: true })
    if (win) {
      wsl('-d', distro, '-u', 'root', '--', 'rm', '-rf', linuxDir)
      wsl('--terminate', distro)
    }
    process.exit()
  })
