import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent' } }))

// Lets a test act after a file is read and before the reader gets its text, like a slow disk; see
// which appends asked to be flushed and which folders were flushed; and make a flush fail.
const fsHooks = vi.hoisted(
  (): {
    afterRead: ((path: string) => Promise<void>) | null
    flushes: boolean[]
    syncedFolders: string[]
    failFlush: boolean
  } => ({ afterRead: null, flushes: [], syncedFolders: [], failFlush: false })
)
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    readFile: async (path: string, encoding: BufferEncoding) => {
      const text = await actual.readFile(path, encoding)
      await fsHooks.afterRead?.(path)
      return text
    },
    appendFile: async (path: string, data: string, options: { flush?: boolean }) => {
      fsHooks.flushes.push(options.flush === true)
      if (options.flush === true && fsHooks.failFlush) {
        // Written, but the disk would not confirm it, as an fsync that fails with EIO.
        await actual.appendFile(path, data, { ...options, flush: false })
        throw new Error('EIO: could not flush')
      }
      return actual.appendFile(path, data, options)
    },
    open: async (path: string, flags?: string) => {
      const handle = await actual.open(path, flags)
      const sync = handle.sync.bind(handle)
      handle.sync = async () => {
        fsHooks.syncedFolders.push(path)
        return sync()
      }
      return handle
    }
  }
})

import type { BrowserPasswordAgentAuditRecord } from '../../shared/browser/passwords/browser-password-agent-access'
import { removeTreeSync } from '../../shared/file-write/windows-transient-lock-removal'
import { recordBeforeUse } from '../agent-secrets/sealed-audit-log'
import {
  BrowserPasswordAgentAuditLog,
  type BrowserPasswordAgentAuditSeal
} from './browser-password-agent-audit-log'

// Reversible but not plain text, so a test can tell sealed bytes from raw ones.
const PREFIX = 'sealed:'
const sealer: BrowserPasswordAgentAuditSeal = {
  seal: (plain) => Buffer.from(PREFIX + Buffer.from(plain).toString('hex')).toString('base64'),
  unseal: (sealed) => {
    const text = Buffer.from(sealed, 'base64').toString()
    return text.startsWith(PREFIX) ? Buffer.from(text.slice(PREFIX.length), 'hex').toString() : null
  }
}

const record = (at: number, entryId = 'e1'): BrowserPasswordAgentAuditRecord => ({
  at,
  entryId,
  pageOrigin: 'https://login.example.test',
  browserProfileId: 'default',
  caller: { kind: 'bot', id: 'bot-1', verified: true },
  action: 'login',
  approval: 'allow-rule',
  result: 'signed_in'
})

describe('BrowserPasswordAgentAuditLog', () => {
  let dir: string
  let path: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-agent-audit-test-'))
    path = join(dir, 'browser-passwords', 'agent-login-audit.log')
    fsHooks.flushes = []
    fsHooks.syncedFolders = []
    fsHooks.failFlush = false
  })

  afterEach(() => removeTreeSync(dir))

  it('appends one sealed line per record and reads them newest first', async () => {
    const log = new BrowserPasswordAgentAuditLog(() => path, sealer)
    await log.append(record(1))
    await log.append(record(2, 'e2'))
    const raw = readFileSync(path, 'utf8')
    expect(raw.split('\n').filter(Boolean)).toHaveLength(2)
    expect(raw).not.toContain('login.example.test')
    expect(raw).not.toContain('bot-1')
    expect((await log.read()).map((r) => r.at)).toEqual([2, 1])
    expect((await log.read({ entryId: 'e2' })).map((r) => r.entryId)).toEqual(['e2'])
    expect(await log.read({ limit: 1 })).toEqual([record(2, 'e2')])
  })

  it('never rewrites a line: earlier bytes stay as they were', async () => {
    const log = new BrowserPasswordAgentAuditLog(() => path, sealer)
    await log.append(record(1))
    const first = readFileSync(path, 'utf8')
    await log.append(record(2))
    expect(readFileSync(path, 'utf8').startsWith(first)).toBe(true)
  })

  it('rotates to .1 at the cap, keeping one older file, and still reads across both', async () => {
    const lineBytes = Buffer.byteLength(`${sealer.seal(JSON.stringify(record(1)))}\n`)
    // Room for exactly three lines per file.
    const log = new BrowserPasswordAgentAuditLog(() => path, sealer, lineBytes * 3)
    for (let at = 1; at <= 7; at += 1) {
      await log.append(record(at))
    }
    expect(readdirSync(join(dir, 'browser-passwords')).sort()).toEqual([
      'agent-login-audit.log',
      'agent-login-audit.log.1'
    ])
    expect(readFileSync(path, 'utf8').split('\n').filter(Boolean)).toHaveLength(1)
    expect(readFileSync(`${path}.1`, 'utf8').split('\n').filter(Boolean)).toHaveLength(3)
    // Records 1–3 went with the second rotation; 4–7 remain.
    expect((await log.read()).map((r) => r.at)).toEqual([7, 6, 5, 4])
  })

  it('reads every record while a rotation waits for the read to finish', async () => {
    const lineBytes = Buffer.byteLength(`${sealer.seal(JSON.stringify(record(1)))}\n`)
    let writeStarted = false
    const watched: BrowserPasswordAgentAuditSeal = {
      ...sealer,
      seal: (plain) => {
        writeStarted = true
        return sealer.seal(plain)
      }
    }
    // Three lines per file: 1–3 in .1, 4–6 in the current file, so the next append rotates.
    const log = new BrowserPasswordAgentAuditLog(() => path, watched, lineBytes * 3)
    for (let at = 1; at <= 6; at += 1) {
      await log.append(record(at))
    }
    let appended: Promise<boolean> | undefined
    fsHooks.afterRead = async (readPath) => {
      if (!readPath.endsWith('.1') || appended) {
        return
      }
      writeStarted = false
      appended = log.append(record(7))
      for (let turn = 0; turn < 5; turn += 1) {
        await Promise.resolve()
      }
      // A write already under way finishes before this slow read reaches the second file.
      if (writeStarted) {
        await appended
      }
    }
    try {
      expect((await log.read()).map((r) => r.at)).toEqual([6, 5, 4, 3, 2, 1])
    } finally {
      fsHooks.afterRead = null
    }
    expect(appended).toBeDefined()
    await appended
    expect((await log.read()).map((r) => r.at)).toEqual([7, 6, 5, 4])
  })

  it('starts the next record on its own line after a torn last line', async () => {
    const log = new BrowserPasswordAgentAuditLog(() => path, sealer)
    await log.append(record(1))
    const torn = String(sealer.seal(JSON.stringify(record(2)))).slice(0, 24)
    writeFileSync(path, `${readFileSync(path, 'utf8')}${torn}`)
    await log.append(record(3))
    expect((await log.read()).map((r) => r.at)).toEqual([3, 1])
  })

  it('counts the limit among the records a filter keeps', async () => {
    const log = new BrowserPasswordAgentAuditLog(() => path, sealer)
    await log.append({ ...record(1), browserProfileId: 'work' })
    await log.append(record(2))
    await log.append(record(3))
    const work = await log.read({ filter: (r) => r.browserProfileId === 'work', limit: 1 })
    expect(work.map((r) => r.at)).toEqual([1])
  })

  it('skips lines that do not unseal or parse', async () => {
    const log = new BrowserPasswordAgentAuditLog(() => path, sealer)
    await log.append(record(1))
    writeFileSync(path, `${readFileSync(path, 'utf8')}garbage\n${sealer.seal('{"at":"x"}')}\n`)
    expect((await log.read()).map((r) => r.at)).toEqual([1])
  })

  it('writes nothing, and never plain text, when storage cannot seal, and says so', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const log = new BrowserPasswordAgentAuditLog(() => path, { ...sealer, seal: () => null })
    await expect(log.append(record(1))).resolves.toBe(false)
    expect(readdirSync(dir)).toEqual([])
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
    await expect(
      new BrowserPasswordAgentAuditLog(() => path, sealer).append(record(2))
    ).resolves.toBe(true)
  })

  it('reads a use once: its result, or its started line when no result followed', async () => {
    const log = new BrowserPasswordAgentAuditLog(() => path, sealer)
    await log.append({ ...record(1), useId: 'u1', result: 'started' })
    await log.append({ ...record(2), useId: 'u1', result: 'signed_in' })
    await log.append({ ...record(3), useId: 'u2', result: 'started' })
    await log.append({ ...record(4), result: 'denied' })
    expect(readFileSync(path, 'utf8').split('\n').filter(Boolean)).toHaveLength(4)
    expect((await log.read()).map((r) => `${r.at} ${r.result}`)).toEqual([
      '4 denied',
      '3 started',
      '2 signed_in'
    ])
    expect((await log.read({ limit: 2 })).map((r) => r.at)).toEqual([4, 3])
  })

  it('uses a value only once its started line is on disk, and never when it cannot be written', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const broken = new BrowserPasswordAgentAuditLog(() => path, { ...sealer, seal: () => null })
    const refused = vi.fn(async () => 'filled')
    await expect(
      recordBeforeUse((line) => broken.append(line), [record(1)], refused)
    ).resolves.toEqual({ recorded: false })
    expect(refused).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()

    const log = new BrowserPasswordAgentAuditLog(() => path, sealer)
    const started: BrowserPasswordAgentAuditRecord = {
      ...record(2),
      useId: 'u1',
      result: 'started'
    }
    const used = await recordBeforeUse(
      (line) => log.append(line),
      [started],
      async () => (await log.read()).map((r) => r.result)
    )
    expect(used).toEqual({ recorded: true, value: ['started'] })
    // A writer that throws instead of answering counts as not written.
    const thrown = vi.fn(async () => 'sent')
    await expect(
      recordBeforeUse(() => Promise.reject(new Error('disk full')), [record(3)], thrown)
    ).resolves.toEqual({ recorded: false })
    expect(thrown).not.toHaveBeenCalled()
  })

  it('flushes a started line, and the name of a file it starts, to the disk before saying it is written', async () => {
    const started = (at: number): BrowserPasswordAgentAuditRecord => ({
      ...record(at),
      useId: `u${at}`,
      result: 'started'
    })
    const lineBytes = Buffer.byteLength(`${sealer.seal(JSON.stringify(started(1)))}\n`)
    // Room for the first four lines, so only the loop below rotates.
    const log = new BrowserPasswordAgentAuditLog(() => path, sealer, lineBytes * 5)
    await log.append(started(1))
    await log.append({ ...record(2), useId: 'u1' })
    await log.append(record(3))
    await log.append(started(4))
    // Only the started lines wait for the disk; a result or a refusal does not.
    expect(fsHooks.flushes).toEqual([true, false, false, true])
    const folder = dirname(path)
    // Windows cannot flush a folder; elsewhere the new file's name is flushed once.
    const once = process.platform === 'win32' ? [] : [folder]
    expect(fsHooks.syncedFolders).toEqual(once)
    // A rotation renames the file and starts a new one: the next started line flushes the folder again.
    while (readdirSync(folder).length < 2) {
      await log.append(record(5))
    }
    await log.append(started(6))
    expect(fsHooks.syncedFolders).toEqual(process.platform === 'win32' ? [] : [folder, folder])
  })

  it('says a started line is not written, and runs nothing, when the disk cannot confirm it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const log = new BrowserPasswordAgentAuditLog(() => path, sealer)
    fsHooks.failFlush = true
    const started: BrowserPasswordAgentAuditRecord = {
      ...record(1),
      useId: 'u1',
      result: 'started'
    }
    const run = vi.fn(async () => 'filled')
    await expect(recordBeforeUse((line) => log.append(line), [started], run)).resolves.toEqual({
      recorded: false
    })
    expect(run).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })
})
