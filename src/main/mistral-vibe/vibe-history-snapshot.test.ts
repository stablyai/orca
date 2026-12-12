import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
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
      await mkdir(home)
      await writeFile(original, 'private fixture', { mode: 0 })
      await expect(copy()).rejects.toBeInstanceOf(VibeStoredSessionError)

      await rm(join(home, 'logs'), { recursive: true })
      await chmod(original, 0o400)
      await chmod(home, 0o500)
      await expect(copy()).rejects.toMatchObject({
        code: 'EACCES',
        syscall: 'mkdir'
      })

      await chmod(home, 0o700)
      await chmod(source, 0o500)
      await copy()
      expect(await readFile(join(destination, 'history.jsonl'), 'utf8')).toBe('private fixture')
      expect((await stat(destination)).mode & 0o777).toBe(0o700)
      expect((await stat(join(destination, 'history.jsonl'))).mode & 0o777).toBe(0o600)
      expect((await stat(source)).mode & 0o777).toBe(0o500)
      await rm(home, { recursive: true })
    } finally {
      await chmod(source, 0o700).catch(() => undefined)
      await rm(root, { recursive: true, force: true })
    }
  }
)
