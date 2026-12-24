import {
  isAbsentTrustPath,
  isDirectTrustPath
} from '../../../agent-launch/trust/agent-trust-path-absence'
import {
  readRawTomlConfig as readRawConfig,
  writeTomlConfigAtomically
} from '../../configuration/toml/config-toml-atomic-write'
import { normalizeCodexTrustProjectPath } from '../identity/codex-trust-identity'
import { stripLeadingBom } from '../toml/config-toml-trust'
import {
  findProjectTrustRemovedBytes,
  hasProjectTrustEntry,
  refusesProjectTrust,
  removeProjectTrustContent,
  upsertProjectTrustContent
} from '../toml/config-toml-project-trust'
import {
  createAgentTrustOwnershipLedger,
  type AgentTrustOwnershipLedger,
  type CreatedTrustRecord
} from '../../../agent-launch/trust/agent-trust-ownership-ledger'
import { canonicalizeAgentTrustPath } from '../../../agent-launch/trust/agent-trust-path-canonicalization'

/**
 * Codex project trust grants and their ownership cleanup. Runs only on the Codex project trust
 * worker, whose one-request-at-a-time queue is the ownership ledger's only writer; the caller
 * holds every config's mutation lock for the whole request. Some main-thread writers replace
 * these configs without that lock, so every publication is conditional on the bytes it read: a
 * newer edit is redone, never overwritten. A main writer can still drop a grant's table; the
 * next launch re-grants it.
 */

const PUBLISH_ATTEMPTS = 3

type ConfigEdit = {
  configPath: string
  raw: string | null
  updated: string
  record: CreatedTrustRecord | null
}

function openLedger(ledgerPath: string): AgentTrustOwnershipLedger {
  return createAgentTrustOwnershipLedger(() => ledgerPath, normalizeCodexTrustProjectPath)
}

function sameRecord(a: CreatedTrustRecord, b: CreatedTrustRecord): boolean {
  return a.configPath === b.configPath && a.written === b.written
}

/** Null when the config refuses the folder. */
function planGrant(configPath: string, projectPath: string): ConfigEdit | null {
  // Only confirmed absence permits seeding an empty config.
  const raw = readRawConfig(configPath)
  const existing = raw === null ? '' : stripLeadingBom(raw)
  if (refusesProjectTrust(existing, projectPath)) {
    return null
  }
  const updated = upsertProjectTrustContent(existing, projectPath, 'trusted')
  // Null also when the project is an inline or dotted entry: the upsert then adds no table.
  const written = hasProjectTrustEntry(existing, projectPath)
    ? null
    : findProjectTrustRemovedBytes(updated, projectPath)
  return {
    configPath,
    raw,
    updated: updated === existing ? (raw ?? '') : updated,
    record: written === null ? null : { configPath, projectPath, written }
  }
}

/**
 * Publishes the edit, redoing it from a fresh read when another writer changed the file first.
 * `recordAhead` runs before every publication so its record is in the ledger before its table.
 * Returns the edit that landed, or null when the config now refuses the folder or it was replaced.
 */
function publishEdit(
  edit: ConfigEdit,
  projectPath: string,
  recordAhead: (record: CreatedTrustRecord | null) => void,
  isCurrent?: () => boolean
): ConfigEdit | null {
  let current: ConfigEdit | null = edit
  for (let attempt = 0; attempt < PUBLISH_ATTEMPTS; attempt++) {
    if (current.updated === current.raw) {
      return current
    }
    recordAhead(current.record)
    if (
      writeTomlConfigAtomically(current.configPath, current.updated, current.raw, {
        backup: true,
        isCurrent
      })
    ) {
      return current
    }
    if (isCurrent && !isCurrent()) {
      return null
    }
    current = planGrant(current.configPath, projectPath)
    if (current === null) {
      return null
    }
  }
  throw new Error(`${edit.configPath} kept changing while Orca updated its project trust`)
}

/** Restores the original bytes, or takes out only Orca's table once another writer edited the file. */
function withdrawEdit(edit: ConfigEdit, projectPath: string, ledgerPath: string): void {
  const { configPath, raw, updated } = edit
  if (raw === updated) {
    return
  }
  // Without a backup: the grant's own publication already kept the original bytes.
  if (!writeTomlConfigAtomically(configPath, raw ?? '', updated, { backup: false })) {
    removeOrcaCreatedProjectTrust(configPath, projectPath, ledgerPath)
  }
}

/** The records the ledger added, or null when it could not be published. */
function applyLedger(
  ledgerPath: string,
  changes: Parameters<AgentTrustOwnershipLedger['apply']>[0]
): CreatedTrustRecord[] | null {
  try {
    return openLedger(ledgerPath).apply(changes)
  } catch (error) {
    // Why: a grant without its record only loses cleanup, never safety.
    console.warn('[codex-config] Failed to record the created project trust entry:', error)
    return null
  }
}

/**
 * Writes `trusted` into each config in order, or into none when any config marks the folder
 * untrusted or the first, which the launch reads, cannot be read to tell. Records the tables it is
 * about to create before publishing any config, so a worker stopped mid-grant still leaves cleanup
 * evidence; a record whose table never landed is harmless, removal forgets it on a byte mismatch.
 */
export function grantCodexProjectTrust(
  configFiles: readonly string[],
  workspacePath: string,
  ledgerPath: string,
  isCurrent?: () => boolean
): void {
  // Codex checks the starting folder before its repository root; no Git-layout lookup is needed.
  const projectPath = canonicalizeAgentTrustPath(workspacePath)
  const edits: ConfigEdit[] = []
  let failure: unknown
  for (const configPath of configFiles) {
    try {
      const edit = planGrant(configPath, projectPath)
      if (edit === null) {
        return
      }
      edits.push(edit)
    } catch (error) {
      if (configPath === configFiles[0]) {
        throw error
      }
      failure ??= error
    }
  }
  // Records the ledger now holds for this grant, and the subset this grant added.
  const recorded: CreatedTrustRecord[] = []
  const added: CreatedTrustRecord[] = []
  const recordAhead = (records: CreatedTrustRecord[]): void => {
    const missing = records.filter((record) => !recorded.some((other) => sameRecord(record, other)))
    if (missing.length === 0) {
      return
    }
    // Why: a redo can change a config's table bytes; swap out the record this grant added for it.
    const stale = added.filter((old) =>
      missing.some((record) => record.configPath === old.configPath)
    )
    const newlyAdded = applyLedger(ledgerPath, { record: missing, forget: stale })
    if (newlyAdded) {
      for (const old of stale) {
        added.splice(added.indexOf(old), 1)
        recorded.splice(recorded.indexOf(old), 1)
      }
      recorded.push(...missing)
      added.push(...newlyAdded)
    }
  }
  recordAhead(edits.flatMap(({ record }) => (record ? [record] : [])))
  const published: ConfigEdit[] = []
  try {
    for (const edit of edits) {
      const landed = publishEdit(
        edit,
        projectPath,
        (ahead) => recordAhead(ahead ? [ahead] : []),
        isCurrent
      )
      if (landed === null) {
        // Why popped after: a table that could not be withdrawn keeps its record for cleanup.
        for (const done of published.toReversed()) {
          withdrawEdit(done, projectPath, ledgerPath)
          published.pop()
        }
        break
      }
      published.push(landed)
    }
  } catch (error) {
    failure ??= error
  }
  const landed = published.flatMap(({ record }) => (record ? [record] : []))
  const forget = added.filter((record) => !landed.some((other) => sameRecord(record, other)))
  const record = landed.filter((record) => !recorded.some((other) => sameRecord(record, other)))
  if (forget.length > 0 || record.length > 0) {
    applyLedger(ledgerPath, { record, forget })
  }
  if (failure !== undefined) {
    throw failure
  }
}

export function listCodexProjectTrustOwnedConfigs(
  projectPath: string,
  ledgerPath: string
): string[] {
  return openLedger(ledgerPath).listConfigFiles(projectPath)
}

// Why: the separator below a table belongs to what follows it, not to the table Orca wrote.
function withoutTrailingSeparator(bytes: string): string {
  return bytes.replace(/[\r\n]+$/, '')
}

/** Removes the table only while it still holds exactly what Orca wrote; throws to keep the record for a retry. */
export function removeOrcaCreatedProjectTrust(
  configPath: string,
  projectPath: string,
  ledgerPath: string,
  stillRemoved?: () => boolean
): void {
  const ledger = openLedger(ledgerPath)
  for (let attempt = 0; attempt < PUBLISH_ATTEMPTS; attempt++) {
    if (stillRemoved && (!stillRemoved() || !isDirectTrustPath(configPath))) {
      return
    }
    const raw = readRawConfig(configPath)
    if (raw === null) {
      if (isAbsentTrustPath(configPath) && (!stillRemoved || stillRemoved())) {
        ledger.forget(configPath, projectPath)
      }
      return
    }
    const content = stripLeadingBom(raw)
    const ownedTable = ledger.getWritten(configPath, projectPath)
    const currentTable = findProjectTrustRemovedBytes(content, projectPath)
    if (
      ownedTable === null ||
      currentTable === null ||
      withoutTrailingSeparator(currentTable) !== withoutTrailingSeparator(ownedTable)
    ) {
      // Why: the bytes at the path are no longer what Orca wrote, so the record no longer vouches
      // for the table — dropping it keeps a later pass from deleting someone else's replacement.
      if (
        !stillRemoved ||
        (stillRemoved() &&
          isDirectTrustPath(configPath) &&
          readRawConfig(configPath) === raw &&
          stillRemoved())
      ) {
        ledger.forget(configPath, projectPath)
      }
      return
    }
    const updated = removeProjectTrustContent(content, projectPath)
    if (stillRemoved && !stillRemoved()) {
      return
    }
    if (
      updated === content ||
      writeTomlConfigAtomically(configPath, updated, raw, { backup: true, isCurrent: stillRemoved })
    ) {
      ledger.forget(configPath, projectPath)
      return
    }
  }
  throw new Error(`${configPath} kept changing while Orca removed its project trust`)
}
