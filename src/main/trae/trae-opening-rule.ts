// TRAE's ACP server takes no system prompt; it reads the folder's `.trae/rules/*.md` project
// rules, so Orca's instructions exist as an always-applied rule only while a session opens.
import { createHash, randomUUID } from 'node:crypto'
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  writeFile
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'

// Each launch writes its own file named after a hash of its bytes, so a crashed launch's rule is
// provably Orca's only while its bytes are untouched; an edited one is the user's.
const OWN_RULE_NAME = /^orca-standing-instructions-([0-9a-f]{32})-[0-9a-f-]{36}\.md$/
const LEFTOVER_AGE_MS = 10 * 60_000

/** Opens in one folder wait for each other, so a session never reads another's rule. */
const opening = new Map<string, Promise<void>>()

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    (error: unknown) => !isDefinitiveAbsence(error)
  )
}

function bytesHash(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex').slice(0, 32)
}

/** Removes `file` only while it is a plain file holding exactly the bytes Orca wrote. */
async function removeIfUnchanged(file: string, isUnchanged: (bytes: Buffer) => boolean) {
  const info = await lstat(file).catch(() => undefined)
  if (!info?.isFile()) {
    return
  }
  // Move it aside first so the bytes compared are the bytes removed; restore it if edited.
  const held = join(dirname(file), `.orca-reclaim-${randomUUID()}`)
  await rename(file, held).catch(() => undefined)
  const moved = await lstat(held).catch(() => undefined)
  if (!moved?.isFile()) {
    return
  }
  const bytes = await readFile(held).catch(() => undefined)
  if (bytes && isUnchanged(bytes)) {
    await rm(held, { force: true })
    return
  }
  await rename(held, file).catch(() => undefined)
}

async function sweepLeftoverRules(rulesDir: string): Promise<void> {
  for (const name of await readdir(rulesDir).catch(() => [])) {
    const hash = OWN_RULE_NAME.exec(name)?.[1]
    const file = join(rulesDir, name)
    const info = hash ? await lstat(file).catch(() => undefined) : undefined
    if (!hash || !info || Date.now() - info.mtimeMs < LEFTOVER_AGE_MS) {
      continue
    }
    await removeIfUnchanged(file, (bytes) => bytesHash(bytes) === hash).catch(() => undefined)
  }
}

/** Writes `text` as an always-applied rule in `cwd` and returns what removes it, along with any
 *  folder it made. */
export async function placeTraeOpeningRule(
  cwd: string,
  text: string
): Promise<() => Promise<void>> {
  const key = await realpath(cwd).catch(() => cwd)
  const previous = opening.get(key) ?? Promise.resolve()
  let release!: () => void
  const held = previous.then(() => new Promise<void>((resolve) => (release = resolve)))
  opening.set(key, held)
  await previous
  const releaseFolder = (): void => {
    release()
    if (opening.get(key) === held) {
      opening.delete(key)
    }
  }
  const traeDir = join(cwd, '.trae')
  const rulesDir = join(traeDir, 'rules')
  const bytes = `---\nalwaysApply: true\n---\n${text}\n`
  const path = join(rulesDir, `orca-standing-instructions-${bytesHash(bytes)}-${randomUUID()}.md`)
  const made: string[] = []
  try {
    if (!(await exists(traeDir))) {
      made.push(traeDir)
    }
    if (!(await exists(rulesDir))) {
      made.push(rulesDir)
    }
    await mkdir(rulesDir, { recursive: true })
    await sweepLeftoverRules(rulesDir)
    // Exclusive: never replaces a file, so nothing the user has is overwritten.
    await writeFile(path, bytes, { flag: 'wx', mode: 0o600 })
    return async () => {
      try {
        await removeIfUnchanged(path, (current) => current.toString('utf8') === bytes)
        for (const dir of made.toReversed()) {
          await rmdir(dir).catch(() => undefined)
        }
      } finally {
        releaseFolder()
      }
    }
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
      await rm(path, { force: true }).catch(() => undefined)
    }
    for (const dir of made.toReversed()) {
      await rmdir(dir).catch(() => undefined)
    }
    releaseFolder()
    throw error
  }
}
