/** Saved GLM Coding Plan accounts; entry 0 is the primary plan that feeds the `zcode` usage slot. */
import {
  isZcodePlanSite,
  parseZcodePlanListFile,
  sealPlaintextZcodePlans,
  type ZcodePlanListFile,
  type ZcodePlanRecord
} from './zcode-plan-list-codec'
import { randomUUID } from 'node:crypto'
import { readFile, rename, rm } from 'node:fs/promises'
import { orcaUserDir } from '../credentials/orca-user-directory'
import { join } from 'node:path'
import {
  credentialFileExists,
  hardenCredentialFile,
  inCredentialFileOrder,
  stageCredentialFile
} from '../credentials/credential-file-io'
import { getSecretStore } from '#shared/secure-storage/secret-store'
import {
  getZcodePlanApiKeyPath,
  openZcodePlanApiKeyEnvelope,
  readLegacyZcodePlanApiKeyEnvelope,
  sealZcodePlanApiKey,
  zcodePlanApiKeyEnvelopeProtection
} from './zcode-plan-api-key-envelope'
import { zcodePlanLegacySite } from './zcode-plan-legacy-site'
import type {
  ZcodePlanSite,
  ZcodePlanSummary
} from '#shared/agent-accounts/usage-credentials/zcode-plan-sites'

const ZCODE_PLAN_LIST_FILE = 'zcode-plans.json'
export const LEGACY_ZCODE_PLAN_ID = 'legacy'
const MAX_LABEL_LENGTH = 80

export type ZcodePlanCredentialEntry = {
  id: string
  label: string
  site: ZcodePlanSite
  apiKey: string | null
  error: string | null
}

export const getZcodePlanListPath = (): string => join(orcaUserDir(), ZCODE_PLAN_LIST_FILE)
const lockKey = (): string => `${getZcodePlanListPath()}.mutation`
export const defaultZcodePlanLabel = (index: number): string =>
  index === 0 ? 'GLM Coding Plan' : `GLM Coding Plan ${index + 1}`

/** Build the first list from the legacy key; the envelope is copied verbatim so nothing is re-sealed. */
export function migrateLegacyZcodePlan(
  legacyEnvelope: string | null,
  legacySite: ZcodePlanSite
): ZcodePlanListFile {
  const plans: ZcodePlanRecord[] = legacyEnvelope
    ? [
        {
          id: LEGACY_ZCODE_PLAN_ID,
          label: defaultZcodePlanLabel(0),
          site: legacySite,
          apiKey: legacyEnvelope
        }
      ]
    : []
  return { version: 1, plans }
}

type LoadedZcodePlanList = {
  file: ZcodePlanListFile
  /** Exact bytes behind `file`; null when no list file exists yet (legacy migration). */
  original: string | null
}

async function loadUnlockedWithOriginal(): Promise<LoadedZcodePlanList> {
  const path = getZcodePlanListPath()
  if (await credentialFileExists(path)) {
    try {
      await hardenCredentialFile(path)
    } catch (error) {
      console.warn('[zcode] Failed to harden GLM Coding Plan list file', error)
    }
    const original = await readFile(path, 'utf8')
    try {
      return { file: parseZcodePlanListFile(original), original }
    } catch (error) {
      // Quarantine the unreadable list so one bad file cannot brick every read; its bytes survive for recovery.
      await rename(path, `${path}.corrupt-${Date.now()}`).catch(() => {})
      console.warn('[zcode] Quarantined unreadable GLM Coding Plan list', error)
    }
  }
  // Legacy file stays on disk until its plan is replaced or removed.
  return {
    file: migrateLegacyZcodePlan(await readLegacyZcodePlanApiKeyEnvelope(), zcodePlanLegacySite()),
    original: null
  }
}

async function loadUnlocked(): Promise<ZcodePlanListFile> {
  return (await loadUnlockedWithOriginal()).file
}

async function writeUnlocked(file: ZcodePlanListFile, original: string | null): Promise<boolean> {
  const path = getZcodePlanListPath()
  const hasPlaintext = file.plans.some(
    (plan) => zcodePlanApiKeyEnvelopeProtection(plan.apiKey) === 'plaintext'
  )
  return stageCredentialFile(path, `${JSON.stringify(file, null, 2)}\n`, {
    createDirectory: true,
    requirePrivateWindowsFile: hasPlaintext,
    shouldPublish: async () => {
      if (original === null) {
        return !(await credentialFileExists(path))
      }
      try {
        return (await readFile(path, 'utf8')) === original
      } catch {
        return false
      }
    }
  })
}

const LIST_WRITE_ATTEMPTS = 3

/** Retry a whole-list mutation until it publishes onto the bytes it read, so a concurrent writer
    (desktop app, orcad, startup sealing) is never silently overwritten. */
async function mutateListFile<T>(
  mutate: (file: ZcodePlanListFile) => Promise<{ changed: boolean; result: T }>
): Promise<T> {
  for (let attempt = 0; attempt < LIST_WRITE_ATTEMPTS; attempt += 1) {
    const { file, original } = await loadUnlockedWithOriginal()
    const { changed, result } = await mutate(file)
    if (!changed) {
      return result
    }
    if (await writeUnlocked(file, original)) {
      await retireLegacyFileIfUnused(file)
      return result
    }
    console.warn('[zcode] GLM Coding Plan list changed while saving; retrying')
  }
  throw new Error('The GLM Coding Plan list changed in another Orca process; try again')
}

async function retireLegacyFileIfUnused(file: ZcodePlanListFile): Promise<void> {
  if (file.plans.some((plan) => plan.id === LEGACY_ZCODE_PLAN_ID)) {
    return
  }
  try {
    await rm(getZcodePlanApiKeyPath(), { force: true })
  } catch (error) {
    console.warn('[zcode] Failed to retire legacy GLM Coding Plan API key file', error)
  }
}

function normalizeKey(key: string): string {
  const trimmed = key.trim()
  if (!trimmed) {
    throw new Error('GLM Coding Plan API key is required')
  }
  if (/[\r\n]/.test(trimmed)) {
    throw new Error('GLM Coding Plan API key must be a single line')
  }
  return trimmed
}

function normalizeLabel(label: string | undefined, fallback: string): string {
  const trimmed = (label ?? '').trim().slice(0, MAX_LABEL_LENGTH)
  return trimmed || fallback
}

function openEnvelope(envelope: string): { apiKey: string | null; error: string | null } {
  try {
    return { apiKey: openZcodePlanApiKeyEnvelope(envelope), error: null }
  } catch {
    return { apiKey: null, error: 'GLM Coding Plan API key could not be decrypted' }
  }
}

function secretStoreWorks(): boolean {
  try {
    const store = getSecretStore()
    return (
      store.decryptString(store.encryptString('orca-secret-store-probe')) ===
      'orca-secret-store-probe'
    )
  } catch {
    return false
  }
}

export function listZcodePlanRecords(): Promise<ZcodePlanRecord[]> {
  return inCredentialFileOrder(lockKey(), async () => (await loadUnlocked()).plans)
}

export async function hasZcodePlans(): Promise<boolean> {
  try {
    return (await listZcodePlanRecords()).length > 0
  } catch {
    return false
  }
}

export async function readZcodePlanCredentials(): Promise<ZcodePlanCredentialEntry[]> {
  return (await listZcodePlanRecords()).map((plan) => ({
    id: plan.id,
    label: plan.label,
    site: plan.site,
    ...openEnvelope(plan.apiKey)
  }))
}

function summarizeRecord(plan: ZcodePlanRecord, storeWorks: () => boolean): ZcodePlanSummary {
  const protection = zcodePlanApiKeyEnvelopeProtection(plan.apiKey)
  const opened = openEnvelope(plan.apiKey)
  const unreadable = opened.error
    ? protection === 'sealed' && storeWorks()
      ? 'sealed-elsewhere'
      : 'unreadable'
    : undefined
  return {
    id: plan.id,
    label: plan.label,
    site: plan.site,
    protection,
    ...(unreadable ? { unreadable } : {})
  }
}

export async function summarizeZcodePlans(): Promise<ZcodePlanSummary[]> {
  const records = await listZcodePlanRecords()
  let storeWorks: boolean | null = null
  return records.map((plan) => summarizeRecord(plan, () => (storeWorks ??= secretStoreWorks())))
}

export type ZcodePlanSaveInput = {
  id?: string
  label?: string
  site?: ZcodePlanSite
  apiKey?: string
}

export type ZcodePlanSaveOptions = {
  assertWritable?: (summary: ZcodePlanSummary) => void
}

function assertPlanWritable(
  plan: ZcodePlanRecord,
  assertWritable: ((summary: ZcodePlanSummary) => void) | undefined
): void {
  if (assertWritable) {
    let checkedStore: boolean | null = null
    assertWritable(summarizeRecord(plan, () => (checkedStore ??= secretStoreWorks())))
  }
}

/** Creates a plan when `id` is absent (key required) or updates the named plan. */
export function saveZcodePlan(
  input: ZcodePlanSaveInput,
  options: ZcodePlanSaveOptions = {}
): Promise<string> {
  return inCredentialFileOrder(lockKey(), () =>
    mutateListFile(async (file) => {
      const sealed =
        input.apiKey === undefined ? null : sealZcodePlanApiKey(normalizeKey(input.apiKey))
      if (input.site !== undefined && !isZcodePlanSite(input.site)) {
        throw new Error('GLM Coding Plan site is invalid')
      }
      let id = input.id
      if (id === undefined) {
        if (!sealed) {
          throw new Error('GLM Coding Plan API key is required')
        }
        id = randomUUID()
        file.plans.push({
          id,
          label: normalizeLabel(input.label, defaultZcodePlanLabel(file.plans.length)),
          site: input.site ?? zcodePlanLegacySite(),
          apiKey: sealed.envelope
        })
      } else {
        const index = file.plans.findIndex((plan) => plan.id === id)
        if (index === -1) {
          throw new Error('GLM Coding Plan was not found')
        }
        const current = file.plans[index]
        assertPlanWritable(current, options.assertWritable)
        const replacingLegacyKey = sealed !== null && current.id === LEGACY_ZCODE_PLAN_ID
        file.plans[index] = {
          // A new key on the migrated entry gets a fresh id so the legacy file can retire.
          id: replacingLegacyKey ? randomUUID() : current.id,
          label: normalizeLabel(input.label ?? current.label, defaultZcodePlanLabel(index)),
          site: input.site ?? current.site,
          apiKey: sealed?.envelope ?? current.apiKey
        }
        id = file.plans[index].id
      }
      return { changed: true, result: id }
    })
  )
}

export function mutateLegacyZcodePlan(
  apiKey: string | null,
  assertWritable?: ZcodePlanSaveOptions['assertWritable']
): Promise<void> {
  return inCredentialFileOrder(lockKey(), async () => {
    if (await credentialFileExists(getZcodePlanListPath())) {
      throw new Error('Update Orca to manage saved GLM Coding Plans by ID')
    }
    const path = getZcodePlanApiKeyPath()
    if (apiKey === null) {
      await rm(path, { force: true })
      return
    }
    const [legacy] = migrateLegacyZcodePlan(
      await readLegacyZcodePlanApiKeyEnvelope(),
      zcodePlanLegacySite()
    ).plans
    if (legacy) {
      assertPlanWritable(legacy, assertWritable)
    }
    const sealed = sealZcodePlanApiKey(normalizeKey(apiKey))
    const published = await stageCredentialFile(path, sealed.envelope, {
      createDirectory: true,
      requirePrivateWindowsFile: sealed.plaintext,
      shouldPublish: async () => !(await credentialFileExists(getZcodePlanListPath()))
    })
    if (!published) {
      throw new Error('Update Orca to manage saved GLM Coding Plans by ID')
    }
  })
}

export function removeZcodePlan(targetId: string): Promise<void> {
  return inCredentialFileOrder(lockKey(), () =>
    mutateListFile(async (file) => {
      file.plans = file.plans.filter((plan) => plan.id !== targetId)
      if (getSecretStore().isEncryptionAvailable()) {
        try {
          sealPlaintextZcodePlans(file, getSecretStore())
        } catch {
          // Unsealed entries still require verified private staging.
        }
      }
      return { changed: true, result: undefined }
    })
  )
}

/** Makes a saved plan the primary plan used by the status bar and new ZCode requests. */
export function selectPrimaryZcodePlan(
  id: string,
  options: Pick<ZcodePlanSaveOptions, 'assertWritable'> = {}
): Promise<void> {
  return inCredentialFileOrder(lockKey(), () =>
    mutateListFile(async (file) => {
      const index = file.plans.findIndex((plan) => plan.id === id)
      if (index === -1) {
        throw new Error('GLM Coding Plan was not found')
      }
      assertPlanWritable(file.plans[index], options.assertWritable)
      if (index === 0) {
        return { changed: false, result: undefined }
      }
      const selected = file.plans[index]
      file.plans = [selected, ...file.plans.slice(0, index), ...file.plans.slice(index + 1)]
      return { changed: true, result: undefined }
    })
  )
}
