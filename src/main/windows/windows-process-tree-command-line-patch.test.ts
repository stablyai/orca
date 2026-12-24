import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  windowsProcessTreeAddonDefect,
  windowsProcessTreeAddonPath
} from '../../../config/scripts/native-build/windows/windows-process-tree-gyp-rebuild.mjs'

type AddonRow = {
  pid: number
  ppid: number
  name: string
  commandLine?: string
  creationTimeMs?: number
}

type Addon = {
  getProcessList: (callback: (rows: AddonRow[] | undefined) => void, flags: number) => void
  getProcessCreationTime: (pid: number) => number | undefined
  getSnapshotProcessCreationTime: (pid: number) => number | undefined
}

const addonRequire = createRequire(import.meta.url)

function loadAddon(): Addon {
  return addonRequire(windowsProcessTreeAddonPath())
}

// Windows must load our binary: the unpatched prebuilt emits identical text and would pass if skipped.
describe.runIf(process.platform === 'win32')('windows-process-tree command line addon', () => {
  let addon: Addon
  beforeAll(() => {
    addon = loadAddon()
  })
  const children: { kill: () => void }[] = []
  afterAll(() => {
    for (const child of children) {
      try {
        child.kill()
      } catch {
        // already gone
      }
    }
  })

  const scanRows = async (flags = 2 /* ProcessDataFlag.CommandLine */): Promise<AddonRow[]> =>
    new Promise((resolveScan) => {
      addon.getProcessList((rows) => resolveScan(rows ?? []), flags)
    })

  const scan = async (): Promise<Map<number, string>> =>
    new Map((await scanRows()).map((row) => [row.pid, row.commandLine ?? '']))

  it('was built from the patched source, not the published prebuild', () => {
    // The gate reads the binary: successful require and matching output cannot tell the two apart.
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
    expect(windowsProcessTreeAddonDefect(windowsProcessTreeAddonPath(), arch)).toBeNull()
  })

  it('recovers command lines byte-for-byte, quoting and trailing spaces included', async () => {
    const marker = `orca-cmdline-${Date.now()}`
    // Quotes and trailing whitespace are exactly what a re-quoting bug eats.
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)', `"${marker}"  `], {
      windowsHide: true,
      stdio: 'ignore'
    })
    children.push(child)
    await new Promise((r) => setTimeout(r, 400))

    const rows = await scan()
    const command = rows.get(child.pid!)
    expect(command).toBeDefined()
    expect(command).toContain(marker)
    expect(command!.endsWith('  "') || command!.endsWith('  ')).toBe(true)
  })

  it('lists lsass without reading its command line', async () => {
    const lsass = (await scanRows()).filter((row) => row.name.toLowerCase() === 'lsass.exe')
    expect(lsass).toHaveLength(1)
    expect(lsass[0].commandLine ?? '').toBe('')
  })

  it('reports the querying process and most of the table', async () => {
    const rows = await scan()
    expect(rows.has(process.pid)).toBe(true)
    const recovered = [...rows.values()].filter((command) => command.length > 0)
    // Protected and cross-session processes legitimately deny a handle; a
    // wholesale regression would show up as almost nothing recovered.
    expect(recovered.length).toBeGreaterThan(rows.size * 0.25)
  })

  // #57697: creation times come from the system snapshot, so a non-elevated
  // Orca can prove a pid reused by a service account replaced.
  it('reads creation times for every process, equal to the per-pid getter', async () => {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], {
      windowsHide: true,
      stdio: 'ignore'
    })
    children.push(child)
    const rows = await scanRows(4 /* ProcessDataFlag.CreationTime */)
    const byPid = new Map(rows.map((row) => [row.pid, row]))

    const self = byPid.get(process.pid)
    expect(self?.ppid).toBe(process.ppid)
    expect(self?.name.toLowerCase()).toMatch(/^(node|electron)\.exe$/)
    for (const pid of [process.pid, child.pid!]) {
      const created = byPid.get(pid)?.creationTimeMs
      expect(created).toBeGreaterThan(0)
      expect(created).toBe(addon.getProcessCreationTime(pid))
      expect(addon.getSnapshotProcessCreationTime(pid)).toBe(created)
    }
    // #61561: the snapshot getter also reads another account's process (lsass runs as SYSTEM).
    const lsass = rows.find((row) => row.name.toLowerCase() === 'lsass.exe')
    if (!lsass) {
      throw new Error('lsass.exe missing from the process snapshot')
    }
    expect(addon.getSnapshotProcessCreationTime(lsass.pid)).toBe(lsass.creationTimeMs)
    // Other accounts' processes (lsass, services) included; System's time is not guaranteed.
    expect(rows.filter((row) => row.pid !== 4 && !((row.creationTimeMs ?? 0) > 0))).toEqual([])
  })
})
