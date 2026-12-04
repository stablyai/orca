import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent' } }))

// Lets a test act after a file is read and before the reader gets its text, like a slow disk.
const fsHooks = vi.hoisted((): { afterRead: ((path: string) => Promise<void>) | null } => ({
  afterRead: null
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    readFile: async (path: string, encoding: BufferEncoding) => {
      const text = await actual.readFile(path, encoding)
      await fsHooks.afterRead?.(path)
      return text
    }
  }
})

import type { BrowserPasswordAgentAuditRecord } from '../../shared/browser/passwords/browser-password-agent-access'
import { removeTreeSync } from '../../shared/file-write/windows-transient-lock-removal'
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
    let appended: Promise<void> | undefined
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

  it('writes nothing, and never plain text, when storage cannot seal', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const log = new BrowserPasswordAgentAuditLog(() => path, { ...sealer, seal: () => null })
    await expect(log.append(record(1))).resolves.toBeUndefined()
    expect(readdirSync(dir)).toEqual([])
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })
})
