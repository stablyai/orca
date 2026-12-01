import type { ProfileStateDomainReplacement } from '../../loading-store/profile-writing/profile-state-authority'
import type { ProfileStateAutomationRunsPatch } from '../automation-runs/profile-state-automation-runs-model'
import { isEmptyProfileStateAutomationRunsPatch } from '../automation-runs/profile-state-automation-runs-patch'
import type { openProfileStateDatabase } from '../database/profile-state-database'
import { readProfileStateRevision } from '../database/profile-state-revision'
import { importProfileStateJson } from './profile-state-documents'
import { isRecord, parseProfileStateRoot } from './profile-state-document-validation'
import {
  prepareProfileStateDomainMutation,
  validateProfileStateDomainTransaction
} from './profile-state-domain-write-validation'
import {
  writeProfileStateDomains,
  type ProfileStateDomainTransaction
} from './profile-state-domain-writes'
import {
  prepareProfileStateDomainPatches,
  type ProfileStateDomainPatch
} from './profile-state-domain-patches'

/** Validates every patch's domain and shape; an empty one only marks its domain present, so only
 *  changed ones apply, and their operations are parsed once, by the transaction. */
export function changedSessionPatches(
  patches: readonly ProfileStateDomainPatch[]
): ProfileStateDomainPatch[] {
  prepareProfileStateDomainPatches(
    patches.map((patch: unknown) =>
      isRecord(patch) && Array.isArray(patch.operations) ? { ...patch, operations: [] } : patch
    )
  )
  return patches.filter(({ operations }) => operations.length > 0)
}

/** Splices domain fragments into one document; null payloads are omitted. */
export function spliceProfileStateFragments(
  fragments: readonly ProfileStateDomainReplacement[]
): string {
  const present = fragments.filter(({ payload }) => payload !== null)
  return `{${present.map(({ domain, payload }) => `${JSON.stringify(domain)}:${payload}`).join(',')}}`
}

/** One whole-document payload as per-domain replacements. */
export function splitProfileStatePayload(payload: Buffer): ProfileStateDomainReplacement[] {
  const serialized = payload.toString('utf8')
  if (!Buffer.from(serialized, 'utf8').equals(payload)) {
    throw new Error('Profile state payload is not valid UTF-8')
  }
  return Object.entries(parseProfileStateRoot(serialized)).map(([domain, value]) => {
    const domainPayload = JSON.stringify(value)
    if (domainPayload === undefined) {
      throw new Error(`Profile state domain payload is not serializable: ${domain}`)
    }
    return { domain, payload: domainPayload }
  })
}
export function buildCompleteDocumentReplacements(
  db: ReturnType<typeof openProfileStateDatabase>['db'],
  replacements: readonly ProfileStateDomainReplacement[],
  /** Present domains sent as patches rather than whole payloads. */
  patched: readonly { domain: string }[] = [],
  /** Keep stored automationRuns when it travels as a per-run patch instead of a whole payload. */
  keepAutomationRuns = false
): ProfileStateDomainReplacement[] {
  const domains = new Set(replacements.map(({ domain }) => domain))
  const incoming = new Set([
    ...domains,
    ...patched.map(({ domain }) => domain),
    ...(keepAutomationRuns ? ['automationRuns'] : [])
  ])
  for (const row of db
    .prepare(`SELECT domain FROM profile_state_documents
      UNION SELECT domain FROM profile_state_automation_runs_meta WHERE presence <> 'document'`)
    .all()) {
    if (isDomainRow(row)) {
      domains.add(row.domain)
    }
  }

  return [
    ...replacements,
    ...[...domains]
      .filter((domain) => !incoming.has(domain))
      .map((domain) => ({ domain, payload: null }))
  ]
}

export function planCompleteDomainWrite(
  db: ReturnType<typeof openProfileStateDatabase>['db'],
  replacements: readonly ProfileStateDomainReplacement[],
  patches: readonly ProfileStateDomainPatch[],
  automationRunsPatch?: ProfileStateAutomationRunsPatch
): {
  complete: ProfileStateDomainReplacement[]
  changedPatches: ProfileStateDomainPatch[]
  appliedRunsPatch: ProfileStateAutomationRunsPatch | undefined
  noop: boolean
  useEmptyImport: boolean
} {
  const keepAutomationRuns = automationRunsPatch !== undefined
  if (keepAutomationRuns && replacements.some(({ domain }) => domain === 'automationRuns')) {
    throw new Error('Profile state automationRuns delta repeats domain: automationRuns')
  }
  const appliedRunsPatch =
    automationRunsPatch && !isEmptyProfileStateAutomationRunsPatch(automationRunsPatch)
      ? automationRunsPatch
      : undefined
  const changedPatches = changedSessionPatches(patches)
  const complete = buildCompleteDocumentReplacements(db, replacements, patches, keepAutomationRuns)
  const noop =
    (patches.length > 0 || keepAutomationRuns) &&
    complete.length === 0 &&
    changedPatches.length === 0 &&
    appliedRunsPatch === undefined
  return {
    complete,
    changedPatches,
    appliedRunsPatch,
    noop,
    useEmptyImport: patches.length === 0 && !keepAutomationRuns
  }
}

export function executeCompleteDomainWrite(
  db: ReturnType<typeof openProfileStateDatabase>['db'],
  observedRevision: number | undefined,
  replacements: readonly ProfileStateDomainReplacement[],
  {
    patches = [],
    patching,
    automationRunsPatch
  }: Pick<ProfileStateDomainTransaction, 'patches' | 'patching' | 'automationRunsPatch'> = {},
  assertCurrentRevision: () => void
): number | undefined {
  if (!Array.isArray(replacements) || replacements.length > 0) {
    validateProfileStateDomainTransaction({
      expectedRevision: observedRevision ?? 0,
      replacements
    })
  }
  const currentRevision = readProfileStateRevision(db)
  const plan = planCompleteDomainWrite(db, replacements, patches, automationRunsPatch)
  if (plan.noop) {
    assertCurrentRevision()
    return undefined
  }
  // Patches need the stored copy, so they never take the empty-database import.
  if (plan.useEmptyImport && (currentRevision === 0 || plan.complete.length === 0)) {
    for (const replacement of replacements) {
      prepareProfileStateDomainMutation(replacement)
    }
    return importProfileStateJson(db, spliceProfileStateFragments(replacements), {
      expectedRevision: observedRevision
    })
  }
  return writeProfileStateDomains(db, {
    expectedRevision: observedRevision ?? currentRevision,
    replacements: plan.complete,
    patches: plan.changedPatches,
    patching,
    ...(plan.appliedRunsPatch ? { automationRunsPatch: plan.appliedRunsPatch } : {})
  }).revision
}

function isDomainRow(value: unknown): value is { domain: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    'domain' in value &&
    typeof value.domain === 'string' &&
    value.domain.length > 0
  )
}
