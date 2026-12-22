import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { privateEntry } from '../../antigravity/antigravity-private-file'
import {
  antigravityProfileDir,
  antigravityProfilesRoot,
  isValidAntigravityAccountId,
  profileContext
} from '../../antigravity/profiles/antigravity-profile-paths'
import { writeFileAtomically } from '../../filesystem/atomic-file-publication'
import {
  createAgentTrustOwnershipLedger,
  type CreatedTrustRecord
} from './agent-trust-ownership-ledger'
import { managedAntigravitySettingsPath, editManagedTrust } from './antigravity-profile-trust'

/**
 * Worker-only: removes the `trustedWorkspaces` entries Orca appended for `workspacePath`, keeping
 * any the user had or changed. Runs on the Codex project trust worker so its reads and Windows
 * rename retries stay off Electron main. Never throws.
 */
export function removeOrcaCreatedAntigravityTrust(
  ledgerPath: string,
  workspacePath: string,
  hostOnly = false
): void {
  // Why resolve, not realpath: removal runs after the worktree directory is gone.
  const ownership = createAgentTrustOwnershipLedger(
    () => ledgerPath,
    (projectPath) => resolve(projectPath)
  )
  for (const settingsPath of ownership.listConfigFiles(workspacePath)) {
    if (
      hostOnly &&
      !settingsPath.endsWith(join(sep, '.gemini', 'antigravity-cli', 'settings.json'))
    ) {
      continue
    }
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

let rootIndex:
  | { root: string; generation?: string; names: Set<string>; folded: Set<string> }
  | undefined

export async function removeOrcaCreatedAntigravityProfileTrust(
  ledgerPath: string,
  workspacePath: string,
  data: string
): Promise<void> {
  assert(
    typeof data === 'string' && isAbsolute(data) && !/^[\\/]{2}/.test(data),
    'Expected local absolute profile directory.'
  )
  removeOrcaCreatedAntigravityTrust(ledgerPath, workspacePath, true)
  const ownership = createAgentTrustOwnershipLedger(() => ledgerPath, resolve)
  const root = antigravityProfilesRoot(data)
  const candidates = ownership.listRecords(workspacePath).flatMap((record) => {
    const id = relative(root, record.configPath).split(sep)[0]
    return isValidAntigravityAccountId(id) &&
      managedAntigravitySettingsPath(data, id) === record.configPath
      ? [{ id, record }]
      : []
  })
  if (!candidates.length) {
    return
  }
  const generation = async () => {
    const entry = await privateEntry(root)
    return entry && [entry.dev, entry.ino, entry.ctimeNs, entry.mtimeNs].join('-')
  }
  let index = rootIndex
  rootIndex = undefined
  const initial = await generation()
  const checkRoot = async () => assert.equal(await generation(), initial)
  await profileContext(data, homedir())
  await checkRoot()
  const load = async () => {
    const entries = initial ? await readdir(root) : []
    const folded = new Set(entries.map((name) => name.toLowerCase()))
    return { root, generation: initial, names: new Set(entries), folded }
  }
  if (index?.root !== root || index.generation !== initial) {
    index = await load()
  }
  const forget: CreatedTrustRecord[] = []
  for (const { id, record } of candidates) {
    try {
      const dir = antigravityProfileDir(data, id)
      if (!index.folded.has(id.toLowerCase()) && (await privateEntry(dir).catch(() => true))) {
        index = await load()
        assert(index.folded.has(id.toLowerCase()))
      }
      if (index.names.has(id)) {
        await checkRoot()
        if (!(await editManagedTrust(dir, record.written, false, checkRoot))) {
          continue
        }
      } else if (index.folded.has(id.toLowerCase())) {
        continue
      }
      forget.push(record)
    } catch (error) {
      console.warn('[antigravity-trust] Failed to remove an Orca-created trust entry:', error)
    }
  }
  await checkRoot()
  ownership.apply({ forget })
  rootIndex = index
}
