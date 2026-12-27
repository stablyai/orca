// LAB ONLY: how long the Bun server's own file watcher takes to start and report one file.
import { appendFileSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { getWatcherProcessEntryPath } from '@@/main/filesystem/watcher-process/parcel-watcher-entry-path'
import { WatcherProcessSupervisor } from '@@/main/filesystem/watcher-process/supervision/parcel-watcher-process-supervisor'
const exe = process.platform === 'win32' ? 'orca-sidecar.exe' : 'orca-sidecar'
const args = process.argv.slice(2)
const [mode, slot] = args.length > 1 ? args : ['all', args[0]!]
// The unused fallback script only has to exist.
const entry = getWatcherProcessEntryPath()
if (process.env.GITHUB_ACTIONS) {
  mkdirSync(dirname(entry), { recursive: true })
  writeFileSync(entry, '')
}
const once = async () => {
  const dir = mkdtempSync(join(tmpdir(), 'watch-'))
  const supervisor = new WatcherProcessSupervisor({ useInProcessVitestFallback: false })
  const t = performance.now()
  let subscribed = 0
  await new Promise<void>((ok, no) => {
    supervisor
      .subscribe(
        dir,
        (error, events) =>
          error ? no(error) : events.some((e) => e.path === join(dir, 'ready')) && ok(),
        process.platform === 'win32' ? ({ backend: 'windows' } as never) : {},
        { subscribeTimeoutMs: 80_000, onTerminalError: no }
      )
      .then(() => {
        subscribed = Math.round(performance.now() - t)
        writeFileSync(join(dir, 'ready'), '')
      }, no)
  })
  console.log(`subscribed_ms=${subscribed} total_ms=${Math.round(performance.now() - t)}`)
  process.exit(0)
}
const sample = (label: string, bin: string) => {
  const r = spawnSync(process.execPath, [process.argv[1]!, 'once', slot!], {
    encoding: 'utf8',
    timeout: 100_000,
    windowsHide: true,
    env: { ...process.env, ORCA_SIDECAR_BIN: bin }
  })
  console.log(`WATCH ${label} exit=${r.status} ${(r.stdout + r.stderr).trim().slice(0, 300)}`)
}
if (mode === 'once') {
  await once()
} else {
  const root = mkdtempSync(join(tmpdir(), 'slots-'))
  const original = join(slot!, 'bin', exe)
  sample('first ever', original)
  for (let i = 0; i < 5; i++) {
    sample('same file again', original)
  }
  for (let i = 0; i < 8; i++) {
    const bin = join(root, `new-${i}`, exe)
    mkdirSync(join(root, `new-${i}`))
    copyFileSync(original, bin)
    appendFileSync(bin, randomBytes(32))
    sample('file never seen before', bin)
  }
  for (let i = 0; i < 5; i++) {
    const dir = join(root, `slot-${i}`)
    cpSync(slot!, dir, { recursive: true })
    const bin = join(dir, 'bin', exe)
    appendFileSync(bin, randomBytes(32))
    sample('right after a whole new server folder', bin)
  }
  process.exit(0)
}
