/** Saved GLM Coding Plan accounts; entry 0 is the primary plan that feeds the `zcode` usage slot. */
import { isPlainRecord } from '../../shared/validation/plain-record'
import { randomUUID } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { orcaUserDir } from '../credentials/orca-user-directory'
import { join } from 'node:path'
import {
  credentialFileExists,
  hardenCredentialFile,
  inCredentialFileOrder,
  stageCredentialFile
} from '../credentials/credential-file-io'
import { getSecretStore } from '../../shared/secure-storage/secret-store'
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
} from '../../shared/agent-accounts/usage-credentials/zcode-plan-sites'

const ZCODE_PLAN_LIST_FILE = 'zcode-plans.json'
export const LEGACY_ZCODE_PLAN_ID = 'legacy'
const MAX_LABEL_LENGTH = 80

export type ZcodePlanRecord = {
  id: string
  label: string
  site: ZcodePlanSite
  /** Same envelope format as the legacy single-key file. */
  apiKey: string
}

export type ZcodePlanListFile = { version: 1; plans: ZcodePlanRecord[] }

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

const isSite = (value: unknown): value is ZcodePlanSite => value === 'zai' || value === 'bigmodel'

export function parseZcodePlanListFile(text: string): ZcodePlanListFile {
  const parsed: unknown = JSON.parse(text)
  if (!isPlainRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.plans)) {
    throw new Error('GLM Coding Plan list is malformed')
  }
  const records: ZcodePlanRecord[] = []
  for (const plan of parsed.plans) {
    if (
      !isPlainRecord(plan) ||
      typeof plan.id !== 'string' ||
      !plan.id ||
      records.some((record) => record.id === plan.id) ||
      typeof plan.label !== 'string' ||
      typeof plan.apiKey !== 'string' ||
      !plan.apiKey ||
      !isSite(plan.site)
    ) {
      throw new Error('GLM Coding Plan list is malformed')
    }
    records.push({ id: plan.id, label: plan.label, site: plan.site, apiKey: plan.apiKey })
  }
  return { version: 1, plans: records }
}

async function loadUnlocked(): Promise<ZcodePlanListFile> {
  const path = getZcodePlanListPath()
  if (await credentialFileExists(path)) {
    try {
      await hardenCredentialFile(path)
    } catch (error) {
      console.warn('[zcode] Failed to harden GLM Coding Plan list file', error)
    }
    return parseZcodePlanListFile(await readFile(path, 'utf8'))
  }
  // Legacy file stays on disk until its plan is replaced or removed.
  return migrateLegacyZcodePlan(await readLegacyZcodePlanApiKeyEnvelope(), zcodePlanLegacySite())
}

async function writeUnlocked(file: ZcodePlanListFile): Promise<void> {
  const path = getZcodePlanListPath()
  const hasPlaintext = file.plans.some(
    (plan) => zcodePlanApiKeyEnvelopeProtection(plan.apiKey) === 'plaintext'
  )
  await stageCredentialFile(path, `${JSON.stringify(file, null, 2)}\n`, {
    createDirectory: true,
    requirePrivateWindowsFile: hasPlaintext
  })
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
  target?: 'plan' | 'primary'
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
  return inCredentialFileOrder(lockKey(), async () => {
    const file = await loadUnlocked()
    const sealed =
      input.apiKey === undefined ? null : sealZcodePlanApiKey(normalizeKey(input.apiKey))
    if (input.site !== undefined && !isSite(input.site)) {
      throw new Error('GLM Coding Plan site is invalid')
    }
    let id = options.target === 'primary' ? file.plans[0]?.id : input.id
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
    await writeUnlocked(file)
    await retireLegacyFileIfUnused(file)
    return id
  })
}

export function removeZcodePlan(
  id: string | undefined,
  options: { target?: 'plan' | 'primary' } = {}
): Promise<void> {
  return inCredentialFileOrder(lockKey(), async () => {
    const file = await loadUnlocked()
    const targetId = options.target === 'primary' ? file.plans[0]?.id : id
    if (!targetId) {
      return
    }
    const next = { ...file, plans: file.plans.filter((plan) => plan.id !== targetId) }
    await writeUnlocked(next)
    await retireLegacyFileIfUnused(next)
  })
}

/** Makes a saved plan the primary plan used by the status bar and new ZCode requests. */
export function selectPrimaryZcodePlan(
  id: string,
  options: Pick<ZcodePlanSaveOptions, 'assertWritable'> = {}
): Promise<void> {
  return inCredentialFileOrder(lockKey(), async () => {
    const file = await loadUnlocked()
    const index = file.plans.findIndex((plan) => plan.id === id)
    if (index === -1) {
      throw new Error('GLM Coding Plan was not found')
    }
    assertPlanWritable(file.plans[index], options.assertWritable)
    if (index === 0) {
      return
    }
    const selected = file.plans[index]
    file.plans = [selected, ...file.plans.slice(0, index), ...file.plans.slice(index + 1)]
    await writeUnlocked(file)
  })
}

/** Keeps the primary plan's site aligned with the legacy setting older clients still edit. */
export function setPrimaryZcodePlanSite(site: ZcodePlanSite): Promise<void> {
  return inCredentialFileOrder(lockKey(), async () => {
    const file = await loadUnlocked()
    const primary = file.plans[0]
    if (!primary || primary.site === site) {
      return
    }
    file.plans[0] = { ...primary, site }
    await writeUnlocked(file)
  })
}
