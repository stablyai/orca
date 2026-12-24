import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runProcess } from '@orca/process-host'
import { errorMessage } from '../../../shared/errors/error-message'

export type OnePasswordRefQuery = {
  name: string
  reference: string
  account?: string
}

export type OnePasswordBatchRunner = (
  queries: readonly OnePasswordRefQuery[]
) => Promise<{ resolved: Map<string, string>; errors: Map<string, string> }>

const OP_TIMEOUT_MS = 45_000
const OP_REF_PREFIX = 'op://'
const SAFE_CLI_FLAG_VALUE_RE = /^[A-Za-z0-9._:@/-]+$/

function isSafeOnePasswordRef(reference: string): boolean {
  if (!reference.startsWith(OP_REF_PREFIX) || reference.length > 512) {
    return false
  }
  if (reference.includes('{{') || reference.includes('}}') || /[\r\n\0`]/.test(reference)) {
    return false
  }
  return true
}

function isSafeOnePasswordAccount(account: string): boolean {
  return !account.startsWith('-') && SAFE_CLI_FLAG_VALUE_RE.test(account)
}

async function runSingleOpRead(query: OnePasswordRefQuery): Promise<string> {
  const args = ['--cache=false', 'read', '--no-newline', query.reference]
  if (query.account) {
    args.push(`--account=${query.account}`)
  }
  const result = await runProcess({
    program: 'op',
    args,
    timeoutMs: OP_TIMEOUT_MS
  })
  if (result.code !== 0) {
    const detail = result.stderr.trim() || `op read exited with code ${result.code}`
    throw new Error(`1Password read failed for "${query.name}": ${detail}`)
  }
  return result.stdout
}

async function runBatchOpInjectForAccount(
  account: string | undefined,
  queries: readonly OnePasswordRefQuery[]
): Promise<Map<string, string>> {
  const delimiter = `__ORCA_OP_SEP_${crypto.randomUUID()}__`
  // A delimiter after every reference keeps the newline `op inject` appends out of the last value.
  const template = queries.map((q) => `{{ ${q.reference} }}${delimiter}`).join('')
  const tempFile = path.join(os.tmpdir(), `orca-op-inject-${crypto.randomUUID()}.tpl`)

  try {
    await fs.writeFile(tempFile, template, { encoding: 'utf8', mode: 0o600 })
    const args = ['--cache=false', 'inject', '-i', tempFile]
    if (account) {
      args.push(`--account=${account}`)
    }
    const result = await runProcess({
      program: 'op',
      args,
      timeoutMs: OP_TIMEOUT_MS
    })
    if (result.code !== 0) {
      throw new Error(result.stderr.trim() || `op inject exited with code ${result.code}`)
    }
    const parts = result.stdout.split(delimiter)
    const trailing = parts.pop()
    if (parts.length !== queries.length || trailing?.trim() !== '') {
      throw new Error('1Password batch inject output count mismatch')
    }
    const out = new Map<string, string>()
    queries.forEach((query, index) => {
      out.set(query.name, parts[index]!)
    })
    return out
  } finally {
    await fs.rm(tempFile, { force: true }).catch(() => {})
  }
}

/** Resolve 1Password references using batched `op --cache=false inject` (one biometric prompt per account),
 * falling back to individual `op read` calls so a single broken ref reports accurately. */
export async function resolveOnePasswordBatch(
  queries: readonly OnePasswordRefQuery[]
): Promise<{ resolved: Map<string, string>; errors: Map<string, string> }> {
  const resolved = new Map<string, string>()
  const errors = new Map<string, string>()
  const byAccount = new Map<string, OnePasswordRefQuery[]>()

  for (const query of queries) {
    if (!isSafeOnePasswordRef(query.reference)) {
      errors.set(
        query.name,
        `Invalid 1Password reference: must start with "${OP_REF_PREFIX}" and contain no template or control characters`
      )
      continue
    }
    if (query.account && !isSafeOnePasswordAccount(query.account)) {
      errors.set(query.name, 'Invalid 1Password account identifier')
      continue
    }
    const key = query.account ?? ''
    const group = byAccount.get(key)
    if (group) {
      group.push(query)
    } else {
      byAccount.set(key, [query])
    }
  }

  for (const [accountKey, group] of byAccount) {
    const account = accountKey || undefined
    if (group.length > 1) {
      try {
        const batchValues = await runBatchOpInjectForAccount(account, group)
        for (const [name, value] of batchValues) {
          resolved.set(name, value)
        }
        continue
      } catch {
        // Fall back to sequential reads so individual missing/broken refs get exact errors.
      }
    }
    for (const query of group) {
      try {
        resolved.set(query.name, await runSingleOpRead(query))
      } catch (error) {
        errors.set(query.name, errorMessage(error))
      }
    }
  }

  return { resolved, errors }
}
