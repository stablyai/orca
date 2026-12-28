import { readFileSync, statSync } from 'node:fs'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { isAbsentTrustPath, isDirectTrustPath } from './agent-trust-path-absence'
import { resolve } from 'node:path'
import { resolveCanonicalPluginWritePath } from '../../../shared/agent-launch/plugins/opencode/opencode-plugin-atomic-write'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { writeFileAtomically } from '../../filesystem/atomic-file-publication'
import { ConcurrentFileEditError } from '../../filesystem/concurrent-file-edit-guard'
import { createAgentTrustOwnershipLedger } from './agent-trust-ownership-ledger'

function openLedger(ledgerPath: string) {
  // The checkout no longer exists, so use the same lexical key as the grant.
  return createAgentTrustOwnershipLedger(
    () => ledgerPath,
    (projectPath) => resolve(projectPath)
  )
}

export function listAntigravityTrustOwnedConfigs(ledgerPath: string, workspacePath: string) {
  return openLedger(ledgerPath).listConfigFiles(workspacePath)
}

export function removeOrcaCreatedAntigravityTrust(
  ledgerPath: string,
  workspacePath: string,
  settingsPath: string,
  stillRemoved?: () => boolean
): void {
  const ownership = openLedger(ledgerPath)
  const entry = ownership.getWritten(settingsPath, workspacePath)
  if (entry === null) {
    return
  }
  for (let attempt = 1; ; attempt++) {
    if (stillRemoved && (!stillRemoved() || !isDirectTrustPath(settingsPath))) {
      return
    }
    let content: string
    try {
      content = readFileSync(settingsPath, 'utf-8')
    } catch (error) {
      if (!isDefinitiveAbsence(error) || !isAbsentTrustPath(settingsPath)) {
        throw error
      }
      break
    }
    const updated = removeEntry(entry, content)
    if (updated === undefined) {
      if (
        stillRemoved &&
        (!stillRemoved() ||
          !isDirectTrustPath(settingsPath) ||
          readFileSync(settingsPath, 'utf-8') !== content)
      ) {
        return
      }
      break
    }
    try {
      const settingsTarget = resolveCanonicalPluginWritePath(settingsPath)
      writeFileAtomically(settingsTarget, updated, {
        mode: statSync(settingsTarget).mode & 0o777,
        beforeRename: () => {
          try {
            if (
              (!stillRemoved || stillRemoved()) &&
              readFileSync(settingsPath, 'utf-8') === content &&
              (!stillRemoved || stillRemoved())
            ) {
              return
            }
          } catch (cause) {
            // A checkout probe failure must not trigger Windows ACL repair on the settings directory.
            throw new Error(`Cannot verify removal before updating ${settingsPath}`, { cause })
          }
          throw new ConcurrentFileEditError(settingsPath)
        }
      })
      ownership.forget(settingsPath, workspacePath)
      return
    } catch (error) {
      if (!(error instanceof ConcurrentFileEditError) || attempt >= 3) {
        throw error
      }
    }
  }
  if (!stillRemoved || stillRemoved()) {
    ownership.forget(settingsPath, workspacePath)
  }
}

function removeEntry(entry: string, content: string): string | undefined {
  const parsed = parseJsonWithoutByteOrderMark(content)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return undefined
  }
  const config: Record<string, unknown> = { ...parsed }
  const trusted = Array.isArray(config.trustedWorkspaces) ? config.trustedWorkspaces : []
  const remaining = trusted.filter((existing) => existing !== entry)
  if (remaining.length === trusted.length) {
    return undefined
  }
  config.trustedWorkspaces = remaining
  return `${JSON.stringify(config, null, 2)}\n`
}
