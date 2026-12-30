/** Persist journals in owner-only profile sidecars: older profile schemas drop unknown fields but retain fences, so an in-profile journal could vanish on downgrade. Unreadable journals fail closed. */
import { basename } from 'node:path'
import {
  MAX_ORCAD_MIGRATION_SOURCE_CUTOVERS,
  isRetainedOrcadMigrationSourceCutover,
  parseOrcadMigrationSourceCutover,
  type OrcadMigrationSourceCutover
} from '#shared/orcad-migration/orcad-migration-source-cutover'
import {
  createMigrationJournalDirectory,
  orderMigrationJournalChain,
  type DamagedMigrationJournal
} from './migration-journal-directory'

class OrcadMigrationCutoverJournalUnreadableError extends Error {
  constructor(detail: string) {
    super(`The migration journal cannot be read, so the SSH host stays fenced: ${detail}`)
    this.name = 'OrcadMigrationCutoverJournalUnreadableError'
  }
}

type JournalChangeListener = (userDataPath: string) => void
let journalChangeListener: JournalChangeListener | null = null
const journalChangeSubscribers = new Set<JournalChangeListener>()
let journalRevision = 0
let cachedMigrationSummary: {
  userDataPath: string
  revision: number
  pendingInitialTargetIds: ReadonlySet<string>
  pendingAutomationTargetIds: ReadonlySet<string>
} | null = null

export function setOrcadMigrationJournalChangeListener(
  listener: JournalChangeListener | null
): void {
  journalChangeListener = listener
}

export function onOrcadMigrationJournalChanged(listener: JournalChangeListener): () => void {
  journalChangeSubscribers.add(listener)
  return () => {
    journalChangeSubscribers.delete(listener)
  }
}

export function getOrcadMigrationJournalRevision(): number {
  return journalRevision
}

const journals = createMigrationJournalDirectory({
  directoryName: 'orcad-migration-cutovers',
  // A manifest carries catalog rows and dormant session state, never scrollback bytes.
  maxFileBytes: 16 * 1024 * 1024,
  parse: parseOrcadMigrationSourceCutover,
  unreadable: (detail) => new OrcadMigrationCutoverJournalUnreadableError(detail),
  onChange: (userDataPath) => {
    journalRevision += 1
    cachedMigrationSummary = null
    journalChangeListener?.(userDataPath)
    for (const subscriber of journalChangeSubscribers) {
      subscriber(userDataPath)
    }
  }
})

/** Never skip an unreadable or untrusted journal. */
export function listOrcadMigrationSourceCutovers(
  userDataPath: string
): OrcadMigrationSourceCutover[] {
  return journals.list(userDataPath)
}

const reportedDamage = new Set<string>()

/** The readable journals, for callers that then ask whether a damaged one could concern them. */
export function listReadableOrcadMigrationCutovers(userDataPath: string): {
  cutovers: OrcadMigrationSourceCutover[]
  damaged: DamagedMigrationJournal[]
} {
  const damaged: DamagedMigrationJournal[] = []
  const cutovers = journals.list(userDataPath, (file) => {
    damaged.push(file)
    if (!reportedDamage.has(file.path)) {
      reportedDamage.add(file.path)
      console.warn(
        '[orcad-migration] Left a damaged migration journal alone:',
        file.path,
        file.error
      )
    }
  })
  return { cutovers, damaged }
}

const isUnfinished = (cutover: OrcadMigrationSourceCutover | undefined): boolean =>
  cutover?.phase === 'source-fenced' || cutover?.phase === 'destination-staged'

/** Every different string saved under this key, still quoted. */
function savedStrings(key: string, raw: string): string[] {
  const found = raw.matchAll(new RegExp(`"${key}"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*")`, 'g'))
  return [...new Set([...found].map(([, value]) => value))]
}

/** Unknown unless the file still names its host and nothing in it contradicts that. */
function concernsTarget(
  { path, raw }: DamagedMigrationJournal,
  sshTargetId: string
): boolean | 'unknown' {
  const migrationIds = savedStrings('migrationId', raw)
  const targetIds = savedStrings('sshTargetId', raw)
  if (
    migrationIds.length !== 1 ||
    migrationIds[0] !== JSON.stringify(basename(path, '.json')) ||
    targetIds.length !== 1
  ) {
    return 'unknown'
  }
  return targetIds[0] === JSON.stringify(sshTargetId)
}

/** One migration, whatever state the others' journals are in. */
export function findOrcadMigrationSourceCutover(
  userDataPath: string,
  migrationId: string
): OrcadMigrationSourceCutover | null {
  const { cutovers, damaged } = listReadableOrcadMigrationCutovers(userDataPath)
  const cutover = cutovers.find((entry) => entry.migrationId === migrationId)
  if (!cutover && damaged.length > 0) {
    throw damaged[0].error
  }
  return cutover ?? null
}

export function findOrcadMigrationSourceCutoverForTarget(
  userDataPath: string,
  sshTargetId: string
): OrcadMigrationSourceCutover | null {
  const chain = listOrcadMigrationCutoverChainForTarget(userDataPath, sshTargetId)
  return chain.at(-1) ?? null
}

function getCachedOrcadMigrationSummary(userDataPath: string): {
  pendingInitialTargetIds: ReadonlySet<string>
  pendingAutomationTargetIds: ReadonlySet<string>
} {
  if (
    cachedMigrationSummary &&
    cachedMigrationSummary.userDataPath === userDataPath &&
    cachedMigrationSummary.revision === journalRevision
  ) {
    return cachedMigrationSummary
  }
  const pendingInitialTargetIds = new Set<string>()
  const pendingAutomationTargetIds = new Set<string>()
  let someDamaged = false
  try {
    const cutoversByTargetId = new Map<string, OrcadMigrationSourceCutover[]>()
    const { cutovers, damaged } = listReadableOrcadMigrationCutovers(userDataPath)
    someDamaged = damaged.length > 0
    for (const cutover of cutovers) {
      const list = cutoversByTargetId.get(cutover.sshTargetId)
      if (list) {
        list.push(cutover)
      } else {
        cutoversByTargetId.set(cutover.sshTargetId, [cutover])
      }
    }
    for (const [targetId, entries] of cutoversByTargetId) {
      let chain: OrcadMigrationSourceCutover[]
      try {
        chain = orderMigrationJournalChain(
          entries,
          (detail) => new OrcadMigrationCutoverJournalUnreadableError(detail),
          `SSH target ${targetId}`
        )
      } catch {
        continue
      }
      const head = chain.at(-1)
      if (head && !head.supersedesMigrationId && isUnfinished(head)) {
        pendingInitialTargetIds.add(targetId)
      }
      if (
        chain.some(
          (entry) =>
            entry.phase === 'destination-committed' &&
            (entry.automationsToEnableOnServer?.length ?? 0) > 0
        )
      ) {
        pendingAutomationTargetIds.add(targetId)
      }
    }
  } catch {
    // Unreadable journal directory stays empty here; visibility checks still fail closed.
  }
  const summary = {
    userDataPath,
    revision: journalRevision,
    pendingInitialTargetIds,
    pendingAutomationTargetIds
  }
  // A file that was only locked must count again at the next look.
  cachedMigrationSummary = someDamaged ? null : summary
  return summary
}

/** True when an initial (non-delta) migration stopped before destination-committed and can still resume. */
export function hasPendingInitialOrcadMigrationForTarget(
  userDataPath: string,
  sshTargetId: string
): boolean {
  return getCachedOrcadMigrationSummary(userDataPath).pendingInitialTargetIds.has(sshTargetId)
}

/** True when any committed cutover in the target's chain still owes server automation re-enables. */
export function hasPendingMovedOrcadAutomationsForTarget(
  userDataPath: string,
  sshTargetId: string
): boolean {
  return getCachedOrcadMigrationSummary(userDataPath).pendingAutomationTargetIds.has(sshTargetId)
}

/** Oldest first; throws unless the target's journals form one chain of delta moves, or when a damaged
 *  journal could belong to it. */
export function listOrcadMigrationCutoverChainForTarget(
  userDataPath: string,
  sshTargetId: string
): OrcadMigrationSourceCutover[] {
  const { cutovers, damaged } = listReadableOrcadMigrationCutovers(userDataPath)
  const chain = orderMigrationJournalChain(
    cutovers.filter((cutover) => cutover.sshTargetId === sshTargetId),
    (detail) => new OrcadMigrationCutoverJournalUnreadableError(detail),
    `SSH target ${sshTargetId}`
  )
  // Nothing can follow an unfinished move, so with its first journal present no other one is missing.
  const complete = isUnfinished(chain.at(-1)) && !chain[0]?.supersedesMigrationId
  const concerning = damaged.find((file) => {
    const concerns = concernsTarget(file, sshTargetId)
    return concerns === 'unknown' ? !complete : concerns
  })
  if (concerning) {
    throw concerning.error
  }
  return chain
}

/** Flush before returning so later fence writes always have a durable journal. */
export function writeOrcadMigrationSourceCutover(
  userDataPath: string,
  cutover: OrcadMigrationSourceCutover
): void {
  const parsed = parseOrcadMigrationSourceCutover(cutover)
  const { cutovers: existing, damaged } = listReadableOrcadMigrationCutovers(userDataPath)
  const own = damaged.find((file) => basename(file.path) === `${parsed.migrationId}.json`)
  if (own) {
    throw own.error
  }
  // Finished retained cutovers can wait two releases; only in-flight journals count toward the bound.
  const inFlight = existing.filter(
    (entry) => entry.phase !== 'source-retired' && !isRetainedOrcadMigrationSourceCutover(entry)
  )
  if (
    !existing.some((entry) => entry.migrationId === parsed.migrationId) &&
    inFlight.length + damaged.length >= MAX_ORCAD_MIGRATION_SOURCE_CUTOVERS
  ) {
    throw new Error('orcad_migration_cutover_capacity_exceeded')
  }
  journals.write(userDataPath, parsed)
}

export function removeOrcadMigrationSourceCutover(userDataPath: string, migrationId: string): void {
  journals.remove(userDataPath, migrationId)
}

export function removeOrcadMigrationJournalsForDestination(
  userDataPath: string,
  sshTargetId: string,
  environmentId: string
): void {
  for (const cutover of listOrcadMigrationSourceCutovers(userDataPath)) {
    if (cutover.sshTargetId === sshTargetId && cutover.destinationEnvironmentId === environmentId) {
      removeOrcadMigrationSourceCutover(userDataPath, cutover.migrationId)
    }
  }
}
