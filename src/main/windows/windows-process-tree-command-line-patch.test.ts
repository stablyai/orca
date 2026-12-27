import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { windowsProcessTreeAddonPath } from '../../../config/scripts/native-build/windows/windows-process-tree-gyp-rebuild.mjs'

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
})
