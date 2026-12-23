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
    const variants: Record<string, NodeJS.ProcessEnv> = {
      electron: {},
      aot: {},
      arenaLazy: { MIMALLOC_ARENA_EAGER_COMMIT: '0' },
      lazy: {
        MIMALLOC_ARENA_EAGER_COMMIT: '0',
        MIMALLOC_EAGER_COMMIT: '0',
        MIMALLOC_PURGE_DELAY: '0'
      },
      noJit: { BUN_JSC_useJIT: '0' },
      all: {
        MIMALLOC_ARENA_EAGER_COMMIT: '0',
        MIMALLOC_EAGER_COMMIT: '0',
        MIMALLOC_PURGE_DELAY: '0',
        BUN_JSC_useJIT: '0'
      }
    }
    const names = Object.keys(variants)
    const envKeys = Object.keys(variants.all)
    const samples = new Map<string, { ms: number[]; commit: number[]; ws: number[] }>()
    for (const name of names) {
      samples.set(name, { ms: [], commit: [], ws: [] })
    }
    // ast-grep-ignore: test-no-polling-loop -- temporary paired measurement, not a wait
    for (let i = -1; i < 7; i++) {
      for (const kind of i % 2 ? names : names.toReversed()) {
        vi.stubEnv('ORCA_DESKTOP_BUN_AOT_RUNTIME', kind === 'electron' ? undefined : runtime)
        for (const key of envKeys) {
          vi.stubEnv(key, variants[kind][key])
        }
        let child: ChildProcessWithoutNullStreams | undefined
        const started = performance.now()
        const connection = await startNativeHost(
          { name: 'm', program: process.execPath, args: [join(dir, 'host.cjs')] },
          { onMessage: () => {}, onClose: () => {} },
          (spec) =>
            (child = spawnProcess(kind === 'electron' ? { ...spec, program: electron } : spec))
        )
        const ms = performance.now() - started
        // ast-grep-ignore: test-no-real-time-wait -- temporary measurement needs an idle settle
        await new Promise((r) => setTimeout(r, 3000))
        const self = processes().find((r) => r.ProcessId === child?.pid)!
        if (i >= 0) {
          const sample = samples.get(kind)!
          sample.ms.push(ms)
          sample.commit.push(self.PrivatePageCount / 2 ** 20)
          sample.ws.push(self.wsPrivate / 2 ** 20)
        }
        connection.close()
      }
    }
    for (const [name, sample] of samples) {
      console.log(
        `MEASURE ${name} n=${sample.ms.length} ms=${median(sample.ms).toFixed(1)} commit=${median(sample.commit).toFixed(1)} wsPrivate=${median(sample.ws).toFixed(1)}`
      )
    }
  }, 600_000)
})
