import { join } from 'node:path'
import {
  isCliVaultProviderId,
  type CliVaultAuditApproval,
  type CliVaultAuditRecord
} from '../../shared/cli-vault/cli-vault-types'
import type { BrowserPasswordAgentAuditCaller } from '../../shared/browser/passwords/browser-password-agent-access'
import { SealedAuditLog, type SealedAuditQuery } from '../agent-secrets/sealed-audit-log'
import { cliVaultDirectory } from './cli-vault-store'

export const CLI_VAULT_AUDIT_FILE = 'cli-vault-audit.log'

const CALLER_KINDS: readonly BrowserPasswordAgentAuditCaller['kind'][] = [
  'bot',
  'paired-device',
  'agent-session',
  'local-cli',
  'desktop'
]

const AUDIT_APPROVALS: readonly CliVaultAuditApproval[] = [
  'none',
  'readonly-rule',
  'allow-rule',
  'touch-id',
  'dialog',
  'e2e',
  'declined'
]

function parseCallerKind(value: unknown): BrowserPasswordAgentAuditCaller['kind'] | null {
  return CALLER_KINDS.find((kind) => kind === value) ?? null
}

function parseApproval(value: unknown): CliVaultAuditApproval | null {
  return AUDIT_APPROVALS.find((approval) => approval === value) ?? null
}

function readCaller(value: unknown): BrowserPasswordAgentAuditCaller | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const c = value as Record<string, unknown>
  const kind = parseCallerKind(c.kind)
  if (!kind || !(c.id === null || typeof c.id === 'string') || typeof c.verified !== 'boolean') {
    return null
  }
  return { kind, id: c.id, verified: c.verified }
}

function parseAuditRecord(json: string): CliVaultAuditRecord | null {
  try {
    const value: unknown = JSON.parse(json)
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return null
    }
    const r = value as Record<string, unknown>
    const caller = readCaller(r.caller)
    const approval = parseApproval(r.approval)
    if (
      typeof r.at !== 'number' ||
      !(r.entryId === null || typeof r.entryId === 'string') ||
      typeof r.profileName !== 'string' ||
      !(r.provider === 'unknown' || isCliVaultProviderId(r.provider)) ||
      !caller ||
      !approval ||
      (r.action !== 'cli-run' && r.action !== 'cli-import' && r.action !== 'cli-signin') ||
      typeof r.result !== 'string'
    ) {
      return null
    }
    return {
      at: r.at,
      entryId: r.entryId,
      profileName: r.profileName,
      provider: r.provider,
      caller,
      action: r.action,
      ...(r.classification === 'readonly' ||
      r.classification === 'mutating' ||
      r.classification === 'denied'
        ? { classification: r.classification }
        : {}),
      ...(typeof r.commandSummary === 'string' ? { commandSummary: r.commandSummary } : {}),
      approval,
      ...(typeof r.useId === 'string' ? { useId: r.useId } : {}),
      result: r.result
    }
  } catch {
    return null
  }
}

export class CliVaultAuditLog {
  private readonly log: SealedAuditLog<CliVaultAuditRecord>

  constructor(filePath: () => string = () => join(cliVaultDirectory(), CLI_VAULT_AUDIT_FILE)) {
    this.log = new SealedAuditLog<CliVaultAuditRecord>({
      filePath,
      parse: parseAuditRecord,
      label: 'cli-vault-audit'
    })
  }

  append(record: CliVaultAuditRecord): Promise<boolean> {
    return this.log.append(record)
  }

  read(query?: SealedAuditQuery<CliVaultAuditRecord>): Promise<CliVaultAuditRecord[]> {
    return this.log.read(query)
  }
}

let shared: CliVaultAuditLog | null = null

export function cliVaultAuditLog(): CliVaultAuditLog {
  shared ??= new CliVaultAuditLog()
  return shared
}
