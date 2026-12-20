import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { privateEntry } from '../../antigravity/antigravity-private-file'
import {
  ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME,
  antigravityProfileDir,
  antigravityProfilesRoot,
  isValidAntigravityAccountId,
  profileContext
} from '../../antigravity/profiles/antigravity-profile-paths'
import { writeFileAtomically } from '../../filesystem/atomic-file-publication'
import { createAgentTrustOwnershipLedger } from './agent-trust-ownership-ledger'
import {
  managedAntigravitySettingsPath,
  removeManagedAntigravityWorkspaceTrust
} from './antigravity-profile-trust'

/**
 * Worker-only: removes the `trustedWorkspaces` entries Orca appended for `workspacePath`, keeping
 * any the user had or changed. Runs on the Codex project trust worker so its reads and Windows
 * rename retries stay off Electron main. Never throws.
 */
export function removeOrcaCreatedAntigravityTrust(ledgerPath: string, workspacePath: string): void {
  // Why resolve, not realpath: removal runs after the worktree directory is gone.
  const ownership = createAgentTrustOwnershipLedger(
    () => ledgerPath,
    (projectPath) => resolve(projectPath)
  )
  for (const settingsPath of ownership.listConfigFiles(workspacePath)) {
    try {
      const entry = ownership.getWritten(settingsPath, workspacePath)
      if (entry !== null && existsSync(settingsPath)) {
        removeEntry(settingsPath, entry)
      }
      ownership.forget(settingsPath, workspacePath)
    } catch (error) {
      // Why: keep the record so a later removal can retry an unreadable settings file.
      console.warn('[antigravity-trust] Failed to remove an Orca-created trust entry:', error)
    }
  }
}

function removeEntry(settingsPath: string, entry: string): void {
  const parsed = parseJsonWithoutByteOrderMark(readFileSync(settingsPath, 'utf-8'))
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

function extractExactManagedAccountId(userDataDir: string, settingsPath: string): string | null {
  const root = antigravityProfilesRoot(userDataDir)
  const parts = relative(root, settingsPath).split(sep)
  if (
    parts.length !== 3 ||
    parts[1] !== ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME ||
    parts[2] !== 'settings.json' ||
    !isValidAntigravityAccountId(parts[0])
  ) {
    return null
  }
  const accountId = parts[0]
  return managedAntigravitySettingsPath(userDataDir, accountId) === settingsPath ? accountId : null
}

async function hasCaseAliasProfileDir(root: string, accountId: string): Promise<boolean> {
  const rootEntry = await privateEntry(root)
  if (!rootEntry) {
    return false
  }
  const lower = accountId.toLowerCase()
  const entries = await readdir(root)
  return entries.some((name) => name !== accountId && name.toLowerCase() === lower)
}

/**
 * Worker-only isolated removal: validates every candidate against the trusted profile userData root
 * before any filesystem access, edits only committed private settings, and ignores external rows.
 */
export async function removeOrcaCreatedAntigravityProfileTrust(
  ledgerPath: string,
  workspacePath: string,
  profileUserDataDir: string
): Promise<void> {
  assert(
    typeof profileUserDataDir === 'string' && isAbsolute(profileUserDataDir),
    'Isolated Antigravity trust removal requires an absolute profile userData directory.'
  )
  const userHome = homedir()
  await profileContext(profileUserDataDir, userHome)
  const ownership = createAgentTrustOwnershipLedger(
    () => ledgerPath,
    (projectPath) => resolve(projectPath)
  )
  for (const settingsPath of ownership.listConfigFiles(workspacePath)) {
    const accountId = extractExactManagedAccountId(profileUserDataDir, settingsPath)
    const written = accountId ? ownership.getWritten(settingsPath, workspacePath) : null
    if (!accountId || written === null) {
      continue
    }
    try {
      const { root } = await profileContext(profileUserDataDir, userHome)
      const profileDir = antigravityProfileDir(profileUserDataDir, accountId)
      if (!(await privateEntry(profileDir))) {
        if (await hasCaseAliasProfileDir(root, accountId)) {
          continue
        }
      } else {
        await removeManagedAntigravityWorkspaceTrust({
          userDataDir: profileUserDataDir,
          accountId,
          writtenEntry: written
        })
      }
      ownership.apply({
        forget: [{ configPath: settingsPath, projectPath: workspacePath, written }]
      })
    } catch (error) {
      // Why: keep the record so a later removal can retry an unreadable or unstable profile.
      console.warn('[antigravity-trust] Failed to remove an Orca-created trust entry:', error)
    }
  }
}
