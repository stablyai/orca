import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { createAgentTrustOwnershipLedger } from './agent-trust-ownership-ledger'
import { removeOrcaCreatedAntigravityTrust } from './antigravity-workspace-trust-removal'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('removeOrcaCreatedAntigravityTrust', () => {
  it('removes the entry from a settings.json that starts with a UTF-8 BOM', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-antigravity-trust-removal-'))
    tempDirs.push(dir)
    const settingsPath = join(dir, 'settings.json')
    const ledgerPath = join(dir, 'ledger.json')
    const workspace = resolve(dir, 'workspace')
    const settings = { trustedWorkspaces: ['/user/kept', workspace], otherKey: 1 }
    writeFileSync(settingsPath, `\uFEFF${JSON.stringify(settings)}`)
    createAgentTrustOwnershipLedger(
      () => ledgerPath,
      (projectPath) => resolve(projectPath)
    ).record(settingsPath, workspace, workspace)

    removeOrcaCreatedAntigravityTrust(ledgerPath, workspace, settingsPath)

    expect(parseJsonWithoutByteOrderMark(readFileSync(settingsPath, 'utf-8'))).toEqual({
      trustedWorkspaces: ['/user/kept'],
      otherKey: 1
    })
  })
})
