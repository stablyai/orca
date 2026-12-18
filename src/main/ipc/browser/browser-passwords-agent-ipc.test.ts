import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMainInvokeEvent } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/nonexistent' },
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() }
}))

// Hoisted above the imports; the type annotation is erased, so naming the imported class is fine.
const shared = vi.hoisted((): { log: BrowserPasswordAgentAuditLog | null } => ({ log: null }))
vi.mock('../../browser-passwords/browser-password-agent-audit-log', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  browserPasswordAgentAuditLog: () => shared.log
}))
vi.mock('../../browser-passwords/browser-password-reauth', () => ({
  confirmBrowserPasswordOwner: vi.fn()
}))
// Every request is from Orca's renderer for the browser profile it names.
vi.mock('./browser-passwords-ipc-request', () => ({
  readBrowserPasswordsVaultRequest: (_event: unknown, raw: { browserProfileId: string }) => ({
    args: { ...raw },
    browserProfileId: raw.browserProfileId,
    vault: {}
  }),
  handleBrowserPasswordsChannel: (
    channel: string,
    handler: (event: IpcMainInvokeEvent, raw: unknown) => unknown,
    ipc: { handle: (channel: string, handler: unknown) => void }
  ) => ipc.handle(channel, handler)
}))

import type { BrowserPasswordAgentAuditRecord } from '../../../shared/browser/passwords/browser-password-agent-access'
import { removeTreeSync } from '../../../shared/file-write/windows-transient-lock-removal'
import { SEALED_AUDIT_READ_MAX } from '../../agent-secrets/sealed-audit-log'
import {
  BrowserPasswordAgentAuditLog,
  type BrowserPasswordAgentAuditSeal
} from '../../browser-passwords/browser-password-agent-audit-log'
import { registerBrowserPasswordsAgentHandlers } from './browser-passwords-agent-ipc'

const sealer: BrowserPasswordAgentAuditSeal = {
  seal: (plain) => Buffer.from(plain).toString('base64'),
  unseal: (sealed) => Buffer.from(sealed, 'base64').toString()
}

const record = (at: number, browserProfileId: string): BrowserPasswordAgentAuditRecord => ({
  at,
  entryId: `${browserProfileId}-entry`,
  pageOrigin: 'https://login.example.test',
  browserProfileId,
  caller: { kind: 'bot', id: 'bot-1', verified: true },
  action: 'login',
  approval: 'allow-rule',
  result: 'signed_in'
})

describe('browserPasswords:listAgentAudit', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-agent-audit-ipc-test-'))
  })

  afterEach(() => {
    shared.log = null
    removeTreeSync(dir)
  })

  it("lists a browser profile's records even when other profiles' newer records fill the read cap", async () => {
    const log = new BrowserPasswordAgentAuditLog(() => join(dir, 'agent-login-audit.log'), sealer)
    shared.log = log
    await log.append(record(1, 'work'))
    for (let at = 2; at <= SEALED_AUDIT_READ_MAX + 1; at += 1) {
      await log.append(record(at, 'default'))
    }
    const handlers = new Map<string, (event: IpcMainInvokeEvent, raw: unknown) => unknown>()
    registerBrowserPasswordsAgentHandlers({
      handle: (channel, handler) => handlers.set(channel, handler)
    })
    const list = handlers.get('browserPasswords:listAgentAudit')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked request reader never reads the event.
    const event = {} as IpcMainInvokeEvent

    expect(await list?.(event, { browserProfileId: 'work' })).toEqual([record(1, 'work')])
    expect(await list?.(event, { browserProfileId: 'default' })).toHaveLength(SEALED_AUDIT_READ_MAX)
  })
})
