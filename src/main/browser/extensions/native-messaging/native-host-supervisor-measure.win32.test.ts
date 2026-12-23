import { execFileSync } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import { describe, it, vi } from 'vitest'
import { getForkedChildEntryPath } from '../../../worker-threads/forked-child-entry-path'
import { startNativeHost } from './browser-extension-native-host-process'

vi.mock('../../../worker-threads/forked-child-entry-path', () => ({
  getForkedChildEntryPath: vi.fn()
}))
const ROOT = resolve(__dirname, '../../../../..')

type Row = {
  ProcessId: number
  ParentProcessId: number
  Name: string
  PrivatePageCount: number
  WorkingSetSize: number
  wsPrivate: number
}
function processes(): Row[] {
  const script = `$p=@{}; Get-CimInstance Win32_PerfRawData_PerfProc_Process | % { $p[[int]$_.IDProcess]=[long]$_.WorkingSetPrivate }; Get-CimInstance Win32_Process | % { [pscustomobject]@{ProcessId=[int]$_.ProcessId;ParentProcessId=[int]$_.ParentProcessId;Name=$_.Name;PrivatePageCount=[long]$_.PrivatePageCount;WorkingSetSize=[long]$_.WorkingSetSize;wsPrivate=$p[[int]$_.ProcessId]} } | ConvertTo-Json -Compress`
  return JSON.parse(
    execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
      encoding: 'utf8',
      maxBuffer: 1e8
    })
  )
}
const median = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)]

describe.skipIf(process.platform !== 'win32')('measure', () => {
  // Builds the runtime and takes 11 paired samples.
  it('measures', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-measure-'))
    await writeFile(join(dir, 'host.cjs'), 'process.stdin.resume()')
    const bun = join(ROOT, 'node_modules/bun/bin/bun.exe')
    execFileSync(
      process.execPath,
      [
        join(ROOT, 'config/scripts/desktop-build/build-desktop-bun-aot-runtime.mjs'),
        '--smoke',
        '--out-dir',
        dir
      ],
      { cwd: ROOT, env: { ...process.env, ORCAD_BUN_EXECUTABLE: bun }, stdio: 'inherit' }
    )
    const entry = join(dir, 'supervisor.cjs')
    execFileSync(
      bun,
      [
        'build',
        join(__dirname, 'browser-extension-native-host-supervisor-entry.ts'),
        '--target=node',
        '--format=cjs',
        '--external=node-pty',
        `--outfile=${entry}`
      ],
      { cwd: ROOT, stdio: 'inherit' }
    )
    execFileSync(process.execPath, [join(ROOT, 'node_modules/electron/install.js')], {
      cwd: ROOT,
      stdio: 'inherit'
    })
    const electron = join(ROOT, 'node_modules/electron/dist/electron.exe')
    vi.mocked(getForkedChildEntryPath).mockReturnValue(entry)
    vi.stubEnv('ORCA_APP_RESOURCES_PATH', ROOT)
    const runtime = join(dir, 'orca-runtime.exe')
    const results: Record<
      string,
      {
        ms: number
        priv: number
        wsp: number
        ws: number
        conPriv: number
        conWsp: number
        con: number
      }[]
    > = { electron: [], aot: [] }
    // ast-grep-ignore: test-no-polling-loop -- temporary paired measurement, not a wait
    for (let i = -1; i < 10; i++) {
      for (const kind of i % 2 ? ['electron', 'aot'] : ['aot', 'electron']) {
        vi.stubEnv('ORCA_DESKTOP_BUN_AOT_RUNTIME', kind === 'aot' ? runtime : undefined)
        let child: ChildProcessWithoutNullStreams | undefined
        const started = performance.now()
        const connection = await startNativeHost(
          { name: 'm', program: process.execPath, args: [join(dir, 'host.cjs')] },
          { onMessage: () => {}, onClose: () => {} },
          (spec) => (child = spawnProcess(kind === 'aot' ? spec : { ...spec, program: electron }))
        )
        const ms = performance.now() - started
        // ast-grep-ignore: test-no-real-time-wait, test-no-polling-loop -- temporary measurement needs an idle settle
        await new Promise((r) => setTimeout(r, 3000))
        const rows = processes()
        const self = rows.find((r) => r.ProcessId === child?.pid)!
        const kids = rows.filter((r) => r.ParentProcessId === self.ProcessId)
        const consoles = kids.filter((r) => /conhost/i.test(r.Name))
        if (i <= 0) {
          console.log(
            kind,
            self,
            rows.filter((r) => kids.some((k) => k.ProcessId === r.ParentProcessId)),
            kids
          )
        }
        if (i >= 0) {
          results[kind].push({
            ms,
            priv: self.PrivatePageCount,
            wsp: self.wsPrivate,
            ws: self.WorkingSetSize,
            conPriv: consoles.reduce((s, r) => s + r.PrivatePageCount, 0),
            conWsp: consoles.reduce((s, r) => s + r.wsPrivate, 0),
            con: consoles.length
          })
        }
        connection.close()
        // ast-grep-ignore: test-no-real-time-wait, test-no-polling-loop -- temporary measurement needs an idle settle
        await new Promise((r) => setTimeout(r, 500))
      }
    }
    for (const key of ['ms', 'priv', 'wsp', 'ws', 'conPriv', 'conWsp', 'con'] as const) {
      const scale = key === 'ms' || key === 'con' ? 1 : 2 ** 20
      const e = results.electron.map((r) => r[key] / scale)
      const a = results.aot.map((r) => r[key] / scale)
      console.log(
        `MEASURE ${key} electron=${median(e).toFixed(1)} aot=${median(a).toFixed(1)} diff=${median(a.map((v, i) => v - e[i])).toFixed(1)} improved=${a.filter((v, i) => v < e[i]).length}/${a.length}`
      )
    }
  }, 600_000)
})
