/**
 * The sealed record of agents using API keys: one line per `orca http --key` call and one per key per
 * environment it went into, each use that goes ahead after a `started` line sharing its use id. A
 * sibling of the saved-login record, written by the same sealed, append-only writer. Records name
 * the host and method only; Settings reads them.
 */
import { join } from 'node:path'
import type {
  ApiKeyAuditAction,
  ApiKeyAuditRecord,
  ApiKeyEnvLaunch
} from '../../shared/api-keys/api-keys-types'
import { SealedAuditLog, type SealedAuditSeal } from '../agent-secrets/sealed-audit-log'
import {
  AGENT_AUDIT_APPROVALS,
  readAgentAuditCaller,
  readAgentAuditUseId
} from '../browser-passwords/browser-password-agent-audit-record'
import { apiKeysDirectory } from './api-key-store'

export const API_KEY_AUDIT_FILE = 'agent-key-audit.log'

const ACTIONS: readonly ApiKeyAuditAction[] = ['key-http', 'key-env']
const LAUNCHES: readonly ApiKeyEnvLaunch[] = ['bot-launch', 'keys-run']
const SHORT_TEXT_MAX = 256

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function oneOf<T extends string>(options: readonly T[], value: unknown): T | null {
  return options.find((option) => option === value) ?? null
}

function optionalText(value: unknown): string | null | undefined {
  if (value === undefined) {
    return undefined
  }
  return typeof value === 'string' && value.length <= SHORT_TEXT_MAX ? value : null
}

/** A record from one unsealed line, or null when the line is not one. */
export function readApiKeyAuditRecord(json: string): ApiKeyAuditRecord | null {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return null
  }
  if (!isRecord(value)) {
    return null
  }
  const caller = readAgentAuditCaller(value.caller)
  const action = oneOf(ACTIONS, value.action)
  const approval = oneOf(AGENT_AUDIT_APPROVALS, value.approval)
  const host = optionalText(value.host)
  const method = optionalText(value.method)
  const program = optionalText(value.program)
  const launch = value.launch === undefined ? undefined : oneOf(LAUNCHES, value.launch)
  const useId = readAgentAuditUseId(value.useId)
  if (
    typeof value.at !== 'number' ||
    !(value.entryId === null || typeof value.entryId === 'string') ||
    typeof value.keyName !== 'string' ||
    typeof value.result !== 'string' ||
    !caller ||
    !action ||
    !approval ||
    host === null ||
    method === null ||
    program === null ||
    launch === null ||
    useId === null
  ) {
    return null
  }
  return {
    at: value.at,
    entryId: value.entryId,
    keyName: value.keyName,
    caller,
    action,
    approval,
    ...(host !== undefined ? { host } : {}),
    ...(method !== undefined ? { method } : {}),
    ...(launch !== undefined ? { launch } : {}),
    ...(program !== undefined ? { program } : {}),
    ...(useId !== undefined ? { useId } : {}),
    result: value.result
  }
}

/**
 * Builds a record field by field from names, hosts and statuses, so a value at hand can't slip in.
 */
export function apiKeyAuditRecord(input: ApiKeyAuditRecord): ApiKeyAuditRecord {
  return {
    at: input.at,
    entryId: input.entryId,
    keyName: input.keyName,
    caller: {
      kind: input.caller.kind,
      id: input.caller.id,
      verified: input.caller.verified
    },
    action: input.action,
    approval: input.approval,
    ...(input.host !== undefined ? { host: input.host } : {}),
    ...(input.method !== undefined ? { method: input.method } : {}),
    ...(input.launch !== undefined ? { launch: input.launch } : {}),
    ...(input.program !== undefined ? { program: input.program } : {}),
    ...(input.useId !== undefined ? { useId: input.useId } : {}),
    result: input.result
  }
}

function defaultFilePath(): string {
  return join(apiKeysDirectory(), API_KEY_AUDIT_FILE)
}

export class ApiKeyAuditLog extends SealedAuditLog<ApiKeyAuditRecord> {
  constructor(filePath: () => string = defaultFilePath, sealer?: SealedAuditSeal) {
    super({
      filePath,
      parse: readApiKeyAuditRecord,
      label: 'api-keys',
      ...(sealer ? { sealer } : {})
    })
  }
}

let shared: ApiKeyAuditLog | null = null

export function apiKeyAuditLog(): ApiKeyAuditLog {
  shared ??= new ApiKeyAuditLog()
  return shared
}
