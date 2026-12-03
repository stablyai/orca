/**
 * The record of every agent `login` call: one line each, sealed through the same SecretStore as
 * the vault, never holding a password, note or username. Orca only appends; no line is ever
 * rewritten. One file per Orca profile beside its vaults (`browser-passwords/agent-login-audit.log`),
 * covering every browser profile in it (each record names its own). When the next line would take
 * the file past 1 MiB it becomes `agent-login-audit.log.1` (replacing an older one) and a new file
 * starts, so at most about 2 MiB, some 4,000 records, are kept. Only Settings reads it.
 */
import { app } from 'electron'
import { appendFile, mkdir, readFile, rename, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  BROWSER_PASSWORD_AGENT_AUDIT_READ_MAX,
  type BrowserPasswordAgentAuditQuery,
  type BrowserPasswordAgentAuditRecord
} from '../../shared/browser/passwords/browser-password-agent-access'
import { getSecretStore } from '../../shared/secure-storage/secret-store'
import { readBrowserPasswordAgentAuditRecord } from './browser-password-agent-audit-record'
import { getBrowserPasswordVaultProfileDirectory } from './browser-password-vault-directory'
import { browserPasswordProtectionFailure } from './browser-password-vault-file'

export const BROWSER_PASSWORD_AGENT_AUDIT_FILE = 'agent-login-audit.log'
export const BROWSER_PASSWORD_AGENT_AUDIT_MAX_BYTES = 1024 * 1024

export type BrowserPasswordAgentAuditSeal = {
  seal: (plain: string) => string | null
  unseal: (sealed: string) => string | null
}

const secretStoreSeal: BrowserPasswordAgentAuditSeal = {
  // Unprotected storage writes nothing: a plain-text record would outlive the vault's protection.
  seal: (plain) =>
    browserPasswordProtectionFailure()
      ? null
      : getSecretStore().encryptString(plain).toString('base64'),
  unseal: (sealed) => {
    try {
      return getSecretStore().decryptString(Buffer.from(sealed, 'base64'))
    } catch {
      return null
    }
  }
}

function defaultFilePath(): string {
  const root = getBrowserPasswordVaultProfileDirectory() ?? app.getPath('userData')
  return join(root, 'browser-passwords', BROWSER_PASSWORD_AGENT_AUDIT_FILE)
}

async function sizeOf(path: string): Promise<number> {
  try {
    return (await stat(path)).size
  } catch {
    return 0
  }
}

async function linesOf(path: string): Promise<string[]> {
  try {
    return (await readFile(path, 'utf8')).split('\n').filter((line) => line.length > 0)
  } catch {
    return []
  }
}

export class BrowserPasswordAgentAuditLog {
  // Appends run one at a time so a rotation never splits or interleaves lines.
  private queue: Promise<void> = Promise.resolve()

  constructor(
    private readonly filePath: () => string = defaultFilePath,
    private readonly sealer: BrowserPasswordAgentAuditSeal = secretStoreSeal,
    private readonly maxBytes: number = BROWSER_PASSWORD_AGENT_AUDIT_MAX_BYTES
  ) {}

  /** Resolves once the line is on disk or could not be written; never rejects. */
  append(record: BrowserPasswordAgentAuditRecord): Promise<void> {
    const next = this.queue.then(() => this.write(record))
    this.queue = next.catch((error: unknown) => {
      console.warn('[browser-passwords] Could not write the agent login record:', error)
    })
    return this.queue
  }

  private async write(record: BrowserPasswordAgentAuditRecord): Promise<void> {
    const sealed = this.sealer.seal(JSON.stringify(record))
    if (sealed === null) {
      throw new Error('secure storage is not available')
    }
    const line = `${sealed}\n`
    const path = this.filePath()
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    const size = await sizeOf(path)
    if (size > 0 && size + Buffer.byteLength(line) > this.maxBytes) {
      await rename(path, `${path}.1`)
    }
    await appendFile(path, line, { encoding: 'utf8', mode: 0o600 })
  }

  /** Newest first; lines that do not unseal or parse are skipped. */
  async read(
    query: BrowserPasswordAgentAuditQuery = {}
  ): Promise<BrowserPasswordAgentAuditRecord[]> {
    await this.queue
    const path = this.filePath()
    const lines = [...(await linesOf(`${path}.1`)), ...(await linesOf(path))]
    const limit = Math.min(
      query.limit ?? BROWSER_PASSWORD_AGENT_AUDIT_READ_MAX,
      BROWSER_PASSWORD_AGENT_AUDIT_READ_MAX
    )
    const records: BrowserPasswordAgentAuditRecord[] = []
    for (let index = lines.length - 1; index >= 0 && records.length < limit; index -= 1) {
      const plain = this.sealer.unseal(lines[index])
      const record = plain === null ? null : readBrowserPasswordAgentAuditRecord(plain)
      if (record && (query.entryId === undefined || record.entryId === query.entryId)) {
        records.push(record)
      }
    }
    return records
  }
}

let shared: BrowserPasswordAgentAuditLog | null = null

export function browserPasswordAgentAuditLog(): BrowserPasswordAgentAuditLog {
  shared ??= new BrowserPasswordAgentAuditLog()
  return shared
}
