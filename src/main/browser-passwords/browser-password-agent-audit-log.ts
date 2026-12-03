/**
 * The record of every agent `login` call: one line each, sealed through the same SecretStore as
 * the vault, never holding a password, note or username. Orca only appends; no line is ever
 * rewritten. One file per Orca profile beside its vaults (`browser-passwords/agent-login-audit.log`),
 * covering every browser profile in it (each record names its own). When the next line would take
 * the file past 1 MiB it becomes `agent-login-audit.log.1` (replacing an older one) and a new file
 * starts, so at most about 2 MiB, some 4,000 records, are kept. Only Settings reads it.
 */
import { app } from 'electron'
import { join } from 'node:path'
import type { BrowserPasswordAgentAuditRecord } from '../../shared/browser/passwords/browser-password-agent-access'
import {
  SEALED_AUDIT_MAX_BYTES,
  SealedAuditLog,
  secretStoreAuditSeal,
  type SealedAuditSeal
} from '../agent-secrets/sealed-audit-log'
import { readBrowserPasswordAgentAuditRecord } from './browser-password-agent-audit-record'
import { getBrowserPasswordVaultProfileDirectory } from './browser-password-vault-directory'

export const BROWSER_PASSWORD_AGENT_AUDIT_FILE = 'agent-login-audit.log'
export const BROWSER_PASSWORD_AGENT_AUDIT_MAX_BYTES = SEALED_AUDIT_MAX_BYTES

export type BrowserPasswordAgentAuditSeal = SealedAuditSeal

function defaultFilePath(): string {
  const root = getBrowserPasswordVaultProfileDirectory() ?? app.getPath('userData')
  return join(root, 'browser-passwords', BROWSER_PASSWORD_AGENT_AUDIT_FILE)
}

export class BrowserPasswordAgentAuditLog extends SealedAuditLog<BrowserPasswordAgentAuditRecord> {
  constructor(
    filePath: () => string = defaultFilePath,
    sealer: SealedAuditSeal = secretStoreAuditSeal,
    maxBytes: number = BROWSER_PASSWORD_AGENT_AUDIT_MAX_BYTES
  ) {
    super({
      filePath,
      parse: readBrowserPasswordAgentAuditRecord,
      label: 'browser-passwords',
      sealer,
      maxBytes
    })
  }
}

let shared: BrowserPasswordAgentAuditLog | null = null

export function browserPasswordAgentAuditLog(): BrowserPasswordAgentAuditLog {
  shared ??= new BrowserPasswordAgentAuditLog()
  return shared
}
