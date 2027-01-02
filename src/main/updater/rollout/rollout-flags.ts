/**
 * Server-side kill switches and percent cohorts, carried by the update-campaign payload Orca already
 * polls (`nudge.json`). Older builds ignore the block. A flag falls back to its baked value when the
 * block is absent, invalid, or out of the entry's version range, so the payload only moves what it names.
 */
import { createHash, randomUUID } from 'node:crypto'
import { rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { compareVersions, isPrereleaseVersion, isValidVersion } from '../releases/updater-fallback'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../../filesystem/local-file-io/local-regular-file-read'

export const ROLLOUT_FLAG_NAMES = [
  'mac-menu-bar-helper',
  'shared-codex-servers',
  'journal-stored-output-writes',
  'journal-text-tail-writes',
  'legacy-journal-delete',
  'settings-file',
  'mobile-paced-frames'
] as const
export type RolloutFlagName = (typeof ROLLOUT_FLAG_NAMES)[number]

// A flag on everywhere has only its kill switch: `on` at any percent changes nothing.
const BAKED_ON: ReadonlySet<RolloutFlagName> = new Set([
  'journal-stored-output-writes',
  'journal-text-tail-writes'
])

// Off on every build, prerelease included, until the block admits a share: work that can't be undone,
// and the encrypted send path of every relayed phone.
const BAKED_OFF: ReadonlySet<RolloutFlagName> = new Set([
  'legacy-journal-delete',
  'mobile-paced-frames'
])

/** Prerelease (hourly/team) builds dogfood each flip before any stable percentage. */
export function bakedRolloutFlag(name: RolloutFlagName, appVersion: string): boolean {
  if (BAKED_OFF.has(name)) {
    return false
  }
  return BAKED_ON.has(name) || isPrereleaseVersion(appVersion)
}

let installIdForCohorts: string | null = null

/** The telemetry install id, set once at startup, for flags that resolve away from settings. */
export function setRolloutInstallId(installId: string | null): void {
  installIdForCohorts = installId || null
}

export function rolloutInstallId(): string | null {
  return installIdForCohorts
}

// Why not strict: a newer server may add fields; an entry this build can't read falls back alone.
const rolloutFlagEntrySchema = lazyZodSchema(() =>
  z
    .object({
      // `off` is the kill switch; `on` admits `percent` of installs; `default` defers to the build.
      state: z.enum(['default', 'off', 'on']),
      percent: z.number().min(0).max(100).optional(),
      minVersion: z.string().refine(isValidVersion).optional(),
      maxVersion: z.string().refine(isValidVersion).optional()
    })
    .refine(
      (entry) =>
        entry.minVersion === undefined ||
        entry.maxVersion === undefined ||
        compareVersions(entry.minVersion, entry.maxVersion) <= 0
    )
)

export type RolloutFlagEntry = z.infer<typeof rolloutFlagEntrySchema>
export type RolloutConfig = Partial<Record<RolloutFlagName, RolloutFlagEntry>>

const campaignRolloutSchema = lazyZodSchema(() =>
  z.object({
    rollout: z.object({
      version: z.literal(1),
      flags: z.record(z.string(), z.unknown())
    })
  })
)

/** Per flag: a readable entry, 'keep' (unreadable, keeps the earlier one), or absent (removed). */
type RolloutPatch = Partial<Record<RolloutFlagName, RolloutFlagEntry | 'keep'>>

function parseRolloutPatch(payload: unknown): RolloutPatch | null {
  const campaign = campaignRolloutSchema.safeParse(payload)
  if (!campaign.success) {
    return null
  }
  const patch: RolloutPatch = {}
  for (const name of ROLLOUT_FLAG_NAMES) {
    const raw = campaign.data.rollout.flags[name]
    if (raw !== undefined) {
      const parsed = rolloutFlagEntrySchema.safeParse(raw)
      if (parsed.success) {
        patch[name] = parsed.data
      } else if (!BAKED_OFF.has(name)) {
        // These drop to their baked off instead: the entry may be a revocation.
        patch[name] = 'keep'
      }
    }
  }
  return patch
}

function applyRolloutPatch(patch: RolloutPatch, previous: RolloutConfig | null): RolloutConfig {
  const config: RolloutConfig = {}
  for (const name of ROLLOUT_FLAG_NAMES) {
    const entry = patch[name] === 'keep' ? previous?.[name] : patch[name]
    if (entry) {
      config[name] = entry
    }
  }
  return config
}

/** The patch equal to applying `older` and then `newer`. */
function foldRolloutPatches(older: RolloutPatch, newer: RolloutPatch): RolloutPatch {
  const folded: RolloutPatch = {}
  for (const name of ROLLOUT_FLAG_NAMES) {
    const entry = newer[name] === 'keep' ? older[name] : newer[name]
    if (entry) {
      folded[name] = entry
    }
  }
  return folded
}

/** Reads the optional `rollout` block; an unreadable entry keeps `previous`'s so a typo can't drop a kill switch. */
export function parseRolloutConfig(
  payload: unknown,
  previous: RolloutConfig | null = null
): RolloutConfig | null {
  const patch = parseRolloutPatch(payload)
  return patch ? applyRolloutPatch(patch, previous) : null
}

/** Stable per install and flag in [0, 100); salting by flag keeps cohorts independent. */
export function rolloutBucket(installId: string, name: RolloutFlagName): number {
  const digest = createHash('sha256').update(`${name}:${installId}`).digest()
  return (digest.readUInt32BE(0) % 10_000) / 100
}

export type RolloutFlagContext = {
  config: RolloutConfig | null
  appVersion: string
  installId: string | null
}

export function resolveRolloutFlag(name: RolloutFlagName, context: RolloutFlagContext): boolean {
  const baked = bakedRolloutFlag(name, context.appVersion)
  const entry = context.config?.[name]
  if (!entry || entry.state === 'default' || !isValidVersion(context.appVersion)) {
    return baked
  }
  if (
    (entry.minVersion !== undefined && compareVersions(context.appVersion, entry.minVersion) < 0) ||
    (entry.maxVersion !== undefined && compareVersions(context.appVersion, entry.maxVersion) > 0)
  ) {
    return baked
  }
  if (entry.state === 'off') {
    return false
  }
  const percent = entry.percent ?? 100
  // A stable percentage narrows stable builds only; prerelease builds keep dogfooding.
  if (percent >= 100 || baked) {
    return true
  }
  // Why baked without an id: an unbucketable install must not join every cohort at once.
  return context.installId ? rolloutBucket(context.installId, name) < percent : baked
}

type RolloutConfigListener = (config: RolloutConfig) => void
const listeners = new Set<RolloutConfigListener>()

/** Each readable block as it arrives, for flags that apply mid-run; launch-time flags ignore it. */
export function onRolloutConfigReceived(listener: RolloutConfigListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const CACHE_FILE = 'rollout-flags.json'
const MAX_CACHE_BYTES = 64 * 1024
let cachedConfig: RolloutConfig | null = null
let cachedText: string | null = null
let lastRecorded: RolloutConfig | null = null
let loading: Promise<void> | null = null
// Blocks wait only for the saved file to load, never for a save; one save runs at a time, of the newest.
let pending: RolloutPatch | null = null
let unsaved: RolloutConfig | null = null
let loaded = false
let saving: Promise<void> | null = null

async function readRolloutCache(): Promise<string> {
  const { handle, stats } = await openLocalRegularFile(join(getCanonicalUserDataPath(), CACHE_FILE))
  try {
    return (await readLocalFileBounded(handle, MAX_CACHE_BYTES, stats.size)).toString('utf8')
  } finally {
    await handle.close()
  }
}

/** Launch-time flips read the last received block; a new block applies from the next launch. */
export function loadCachedRolloutConfig(): Promise<void> {
  loading ??= readRolloutCache().then(
    (text) => {
      cachedText = text
      cachedConfig = parseRolloutConfig({ rollout: { version: 1, flags: JSON.parse(text) } })
      lastRecorded = cachedConfig
    },
    () => {}
  )
  return loading.catch(() => {})
}

export function cachedRolloutConfig(): RolloutConfig | null {
  return cachedConfig
}

let receivedConfig: RolloutConfig | null = null

/** The newest block this process received, for work a stale saved admission must not start. */
export function receivedRolloutConfig(): RolloutConfig | null {
  return receivedConfig
}

/** The newest block this process holds, received or saved, for flags that apply mid-run. */
export function latestRolloutConfig(): RolloutConfig | null {
  return receivedConfig ?? cachedConfig
}

/** Saves each readable block; a failed fetch or unreadable block keeps the last one so a kill switch can't lift. */
export function recordRolloutPayload(payload: unknown): Promise<void> {
  let patch: RolloutPatch | null
  try {
    patch = parseRolloutPatch(payload)
  } catch (error) {
    console.warn('[rollout] could not read rollout flags', error)
    patch = null
  }
  if (patch) {
    pending = pending ? foldRolloutPatches(pending, patch) : patch
    saving ??= drainRolloutSaves()
    if (loaded) {
      applyReceivedRollout()
    }
  }
  return saving ?? Promise.resolve()
}

/** Applies what arrived at once, so a kill switch never waits behind a slow save. */
function applyReceivedRollout(): void {
  if (!pending) {
    return
  }
  // Against what this process last received, not last saved: a failed save must not lift a switch.
  const config = applyRolloutPatch(pending, receivedConfig ?? lastRecorded)
  pending = null
  // Held before notifying and whatever the save does, so a writer opened later starts from it.
  receivedConfig = config
  unsaved = config
  queueRolloutDelivery()
}

let deliveryQueued = false

/** One queued delivery of the newest block, so a listener recording a block can't leave another stale. */
function queueRolloutDelivery(): void {
  if (deliveryQueued) {
    return
  }
  deliveryQueued = true
  queueMicrotask(() => {
    deliveryQueued = false
    const config = receivedConfig
    if (!config) {
      return
    }
    for (const listener of listeners) {
      try {
        listener(config)
      } catch (error) {
        console.warn('[rollout] a rollout flag listener failed', error)
      }
    }
  })
}

async function drainRolloutSaves(): Promise<void> {
  try {
    await loadCachedRolloutConfig()
    loaded = true
    applyReceivedRollout()
    // One write at a time, newest last, so an older write can't land after a newer block.
    while (unsaved) {
      const config = unsaved
      unsaved = null
      await saveRolloutConfig(config)
    }
  } finally {
    saving = null
  }
}

async function saveRolloutConfig(config: RolloutConfig): Promise<void> {
  const text = JSON.stringify(config)
  if (text === cachedText) {
    return
  }
  const target = join(getCanonicalUserDataPath(), CACHE_FILE)
  const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(tmp, text, 'utf8')
    await rename(tmp, target)
    cachedText = text
    lastRecorded = config
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {})
    // A failed save must not stop later ones (a later kill switch still has to land).
    console.warn('[rollout] could not save rollout flags', error)
  }
}

export function resetRolloutConfigForTests(): void {
  cachedConfig = null
  receivedConfig = null
  cachedText = null
  lastRecorded = null
  loading = null
  pending = null
  unsaved = null
  loaded = false
  deliveryQueued = false
  saving = null
}
