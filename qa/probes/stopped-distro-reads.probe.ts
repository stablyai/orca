// Does a paired client's runtime read start a stopped WSL distro with the bridge offline?
// Usage on a hosted Windows runner: node stopped-distro-reads.probe.cjs <distro>. Synthetic data only.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { setAppEnvironment, type AppEnvironment } from '../../orca/src/shared/app-lifecycle/app-environment'
import { resolveAuthorizedPath } from '../../orca/src/main/filesystem/access/filesystem-auth'
import { createLocalFilesystemProvider } from '../../orca/src/main/providers/filesystem/local-provider'
import { RuntimeTerminalArtifacts } from '../../orca/src/main/runtime/terminal/artifacts/terminal-artifacts'
import type { RuntimeStore } from '../../orca/src/main/runtime/construction/runtime-store-contract'
import { resolveFloatingTerminalCwd } from '../../orca/src/main/workspaces/paths/floating-workspace-directory'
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

const scratch = mkdtempSync(join(tmpdir(), 'orca-stopped-reads-'))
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
    getRepos: () => [],
    getProjects: () => [],
    getProjectGroups: () => [],
    getFolderWorkspaces: () => [],
    getAllWorktreeMeta: () => ({})
  } as unknown as RuntimeStore
  setWslBridgeOfflineProjectRoots(() => [])
  noteWslBridgeOffline(true)
  const provider = createLocalFilesystemProvider({
    requireStore: () => store,
    resolveAuthorizedPath: (path, from, options) =>
      resolveAuthorizedPath(path, from, { ...options, extraRoots: [project] })
  })
  const artifacts = new RuntimeTerminalArtifacts({
    resolveRuntimeFileTarget: async () => ({ worktree: { id: 'w' }, executionHostId: 'local' })
  })

  const cases: { name: string; expect: 'starts' | 'stays stopped' | 'question'; run: () => Promise<unknown> }[] = [
    { name: 'control: nothing', expect: 'stays stopped', run: async () => 'idle' },
    { name: 'control: plain stat of the share', expect: 'starts', run: () => stat(file) },
    {
      name: 'control: the guard desktop reads use',
      expect: 'stays stopped',
      run: () => guardWslUncPathAccess(file, () => stat(file))
    },
    {
      name: 'A restored tab or phone preview of a host file (files.resolveTerminalPath)',
      expect: 'question',
      run: () => artifacts.resolveAbsoluteFileGrant({ worktreeId: 'w', absolutePath: file })
    },
    {
      name: 'B floating workspace folder in the distro (any files.* on it)',
      expect: 'question',
      run: () => resolveFloatingTerminalCwd(store, { path: share })
    },
    {
      name: 'C link in a C: project, folder opened (files.readDir)',
      expect: 'question',
      run: () => provider.readDir(join(project, 'link'))
    },
    {
      name: 'D same project, parent listed, follow-links setting on',
      expect: 'question',
      run: () => provider.readDir(project, { followSymlinks: true })
    },
    {
      name: 'E same project, parent listed, follow-links setting off',
      expect: 'question',
      run: () => provider.readDir(project, { followSymlinks: false })
    }
  ]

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
    if (win && probe.expect !== 'question' && probe.expect !== result) {
      invalid++
    }
    console.log(JSON.stringify({ case: probe.name, expect: probe.expect, result: win ? result : 'not Windows', outcome }))
  }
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
    rmSync(join(project, 'link'), { force: true })
    rmSync(scratch, { recursive: true, force: true })
    if (win) {
      wsl('-d', distro, '-u', 'root', '--', 'rm', '-rf', linuxDir)
      wsl('--terminate', distro)
    }
    process.exit()
  })
