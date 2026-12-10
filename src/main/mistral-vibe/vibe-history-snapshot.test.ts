import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { copyVibeHistoryStore } from './vibe-history-snapshot'
import { VibeStoredSessionError } from './vibe-stored-session-error'

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'distinguishes an unreadable stored file from an unwritable scratch destination',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'vibe-history-copy-'))
    const source = join(root, 'session')
    const original = join(source, 'history.jsonl')
    const home = join(root, 'scratch')
    const destination = join(home, 'logs', 'session', 'unified', 'session')
    const copy = () => copyVibeHistoryStore(source, home, 'session', new AbortController().signal)
    try {
      await mkdir(source)
      await mkdir(destination, { recursive: true })
      await writeFile(original, 'private fixture', { mode: 0 })
      await expect(copy()).rejects.toBeInstanceOf(VibeStoredSessionError)

      await chmod(original, 0o600)
      await chmod(destination, 0o500)
      await expect(copy()).rejects.toMatchObject({
        code: 'EACCES',
        syscall: 'copyfile',
        path: original,
        dest: join(destination, 'history.jsonl')
      })

      await chmod(destination, 0o700)
      await copy()
      expect(await readFile(join(destination, 'history.jsonl'), 'utf8')).toBe('private fixture')
    } finally {
      await chmod(destination, 0o700).catch(() => undefined)
      await rm(root, { recursive: true, force: true })
    }
  }
)
