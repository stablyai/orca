import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent' } }))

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
