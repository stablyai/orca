import { readFileSync } from 'node:fs'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { resolve } from 'node:path'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { writeFileAtomically } from '../../filesystem/atomic-file-publication'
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
  settingsPath: string
): void {
  const ownership = openLedger(ledgerPath)
  const entry = ownership.getWritten(settingsPath, workspacePath)
  if (entry === null) {
    return
  }
  let content: string
  try {
    content = readFileSync(settingsPath, 'utf-8')
  } catch (error) {
    // An unavailable WSL share can also report ENOENT.
    if (!isDefinitiveAbsence(error) || isWslUncPath(settingsPath)) {
      throw error
    }
    ownership.forget(settingsPath, workspacePath)
    return
  }
  removeEntry(settingsPath, entry, content)
  ownership.forget(settingsPath, workspacePath)
}

function removeEntry(settingsPath: string, entry: string, content: string): void {
  const parsed = parseJsonWithoutByteOrderMark(content)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return
  }
  const config: Record<string, unknown> = { ...parsed }
  const trusted = Array.isArray(config.trustedWorkspaces) ? config.trustedWorkspaces : []
  const remaining = trusted.filter((existing) => existing !== entry)
  if (remaining.length !== trusted.length) {
    config.trustedWorkspaces = remaining
    writeFileAtomically(settingsPath, `${JSON.stringify(config, null, 2)}\n`)
  }
}
