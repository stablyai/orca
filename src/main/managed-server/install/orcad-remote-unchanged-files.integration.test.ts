// Runs the generated host commands in a real shell: a staged file must always equal the bundle's.
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { createLocalOrcadHostTransport } from './orcad-local-host-transport'
import {
  listNewestOtherSlotStatement,
  parseNewestOtherSlot,
  uploadReusingInstalledSlot
} from './orcad-remote-unchanged-files'

const OLD_SLOT = 'orcad-1.0.0+aaaaaaaaaaaaaaaa'
const NEW_SLOT = 'orcad-1.0.1+bbbbbbbbbbbbbbbb'
const BUNDLE = {
  'orcad.js': 'new launcher',
  'bin/orca-sidecar': 'same tool',
  'out/web/same.js': 'same page',
  'out/web/tampered.js': 'right bytes',
  'out/web/added.js': 'added page'
}
const INSTALLED = {
  'orcad.js': 'old',
  'bin/orca-sidecar': 'same tool',
  'out/web/same.js': 'same page',
  // Same length as the bundle's file, so only its hash can tell.
  'out/web/tampered.js': 'wrong bytes'
}

let root = ''
let stageDir = ''
const conn = createLocalOrcadHostTransport()

async function writeTree(dir: string, files: Record<string, string>): Promise<void> {
  for (const [path, contents] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true })
    await writeFile(join(dir, path), contents, {
      mode: path.startsWith('bin/') ? 0o755 : 0o644
    })
  }
}

async function readTree(dir: string): Promise<Record<string, string>> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true })
  const files = entries.filter((entry) => !entry.isDirectory())
  return Object.fromEntries(
    await Promise.all(
      files.map(async (entry) => {
        const path = join(entry.parentPath, entry.name)
        return [path.slice(dir.length + 1), await readFile(path, 'utf8')] as const
      })
    )
  )
}

async function addSlot(name: string, files: Record<string, string>, age: number): Promise<void> {
  const marker = join(root, name, '.install-complete')
  await writeTree(join(root, name), files)
  await writeFile(marker, '')
  await utimes(marker, age, age)
}

/** Like the real upload, tolerates folders the copy creates at the same time. */
async function extractIntoStage(dir: string): Promise<void> {
  await execCommand(conn, `tar -C '${dir}' -cf - . | tar -xof - -C '${stageDir}'`)
}

/** Uploads into the stage, recording what each upload carried. */
async function stageBundle(
  beforeCopy: () => Promise<void> = async () => {},
  upload = extractIntoStage
): Promise<{ slot: string | undefined; uploads: string[][] }> {
  const uploads: string[][] = []
  const slot = parseNewestOtherSlot(
    await execCommand(conn, listNewestOtherSlotStatement(join(root, NEW_SLOT)))
  )
  if (!slot) {
    return { slot: undefined, uploads }
  }
  await beforeCopy()
  await uploadReusingInstalledSlot({
    conn,
    localDir: join(root, 'bundle'),
    slot,
    slotDir: join(root, slot.name),
    stageDir,
    upload: async (dir) => {
      uploads.push(Object.keys(await readTree(dir)).sort())
      await upload(dir)
      // The copy stops once this returns; let its only batch start first, if there is a slot.
      const copied = join(stageDir, 'out/web/same.js')
      await vi.waitFor(() => expect(existsSync(copied)).toBe(true)).catch(() => {})
    }
  })
  return { slot: slot.name, uploads }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orcad-reuse-'))
  stageDir = join(root, NEW_SLOT, '.stage-test')
  await mkdir(stageDir, { recursive: true })
  await writeTree(join(root, 'bundle'), BUNDLE)
  await addSlot(OLD_SLOT, INSTALLED, 2_000)
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

// Only Linux hosts reuse files.
describe.runIf(process.platform === 'linux')('reusing files of an installed server', () => {
  it('uploads new, changed and same-size tampered files, and copies the rest', async () => {
    const { uploads } = await stageBundle()

    expect(uploads).toEqual([['orcad.js', 'out/web/added.js'], ['out/web/tampered.js']])
    expect(await readTree(stageDir)).toEqual(BUNDLE)
    expect((await stat(join(stageDir, 'bin/orca-sidecar'))).mode & 0o777).toBe(0o755)
    // A shared inode would let a write in one slot change the other.
    expect((await stat(join(stageDir, 'out/web/same.js'))).nlink).toBe(1)
    expect(await readTree(join(root, OLD_SLOT))).toEqual({ ...INSTALLED, '.install-complete': '' })
  })

  it('picks the newest finished slot and ignores slots being removed', async () => {
    await addSlot('orcad-1.0.0+cccccccccccccccc', INSTALLED, 3_000)
    await addSlot('orcad-1.0.0+dddddddddddddddd.gc-tombstone.1.2', INSTALLED, 4_000)
    await writeTree(join(root, 'orcad-1.0.0+eeeeeeeeeeeeeeee'), INSTALLED)

    expect((await stageBundle()).slot).toBe('orcad-1.0.0+cccccccccccccccc')
  })

  it('uploads everything when the slot disappears before the copy', async () => {
    await stageBundle(() => rm(join(root, OLD_SLOT), { recursive: true }))

    expect(await readTree(stageDir)).toEqual(BUNDLE)
  })

  it('uploads the whole bundle again when a partial upload fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let attempts = 0
    const { uploads } = await stageBundle(undefined, async (dir) => {
      if (++attempts === 1) {
        await writeFile(join(stageDir, 'orcad.js'), 'torn')
        throw Object.assign(new Error('tar failed'), { exitCode: 2, stdout: '' })
      }
      await extractIntoStage(dir)
    })

    expect(uploads.at(-1)).toEqual(Object.keys(BUNDLE).sort())
    expect(await readTree(stageDir)).toEqual(BUNDLE)
  })

  it('never writes again while a host command may still be running', async () => {
    let attempts = 0
    // A dropped connection closes the channel without an exit status.
    const dropped = Object.assign(new Error('closed'), { exitCode: undefined, stdout: '' })
    await expect(
      stageBundle(undefined, async () => {
        attempts++
        throw dropped
      })
    ).rejects.toBe(dropped)
    expect(attempts).toBe(1)
  })
})
