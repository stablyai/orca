import { readFile } from 'node:fs/promises'
import { parseJsonWithoutByteOrderMark } from '../../../../../shared/text/byte-order-mark'
import {
  buildDnrRulesetInSlices,
  type DnrInvalidRulePolicy
} from '../rule-compilation/ruleset-builder'
import { resolveInsideExtensionDirectory } from '../../installation/browser-extension-manifest'
import type { DnrRulesetIndex } from '../indexing/ruleset-index'
import type { DnrRulesetSource } from '../rule-compilation/rule-types'

/** One manifest declarative_net_request.rule_resources entry. */
export type DnrManifestRuleset = {
  id: string
  path: string
  /** Enabled by the manifest; the extension can change it with updateEnabledRulesets. */
  enabled: boolean
  source: Extract<DnrRulesetSource, { kind: 'static' }>
}

export type DnrBuiltRuleset = {
  index: DnrRulesetIndex
  ruleCount: number
  regexRuleCount: number
  /** Has rules that act once response headers arrive (onHeadersReceived must run). */
  usesResponseStage: boolean
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

export function readDnrManifestRulesets(manifest: unknown): DnrManifestRuleset[] {
  const resources = record(record(manifest)?.declarative_net_request)?.rule_resources
  if (!Array.isArray(resources)) {
    return []
  }
  const rulesets: DnrManifestRuleset[] = []
  for (const entry of resources) {
    const fields = record(entry)
    const id = fields?.id
    const path = fields?.path
    if (typeof id !== 'string' || typeof path !== 'string' || id.startsWith('_')) {
      continue
    }
    rulesets.push({
      id,
      path,
      enabled: fields?.enabled === true,
      source: { kind: 'static', id, manifestIndex: rulesets.length }
    })
  }
  return rulesets
}

/** Response-header conditions, or response-header modifications applied at onHeadersReceived. */
export function dnrRulesUseResponseStage(rules: readonly unknown[]): boolean {
  return rules.some((rule) => {
    const condition = record(record(rule)?.condition)
    const action = record(record(rule)?.action)
    return (
      condition?.responseHeaders !== undefined ||
      condition?.excludedResponseHeaders !== undefined ||
      (action?.type === 'modifyHeaders' && action.responseHeaders !== undefined)
    )
  })
}

// Why time-boxed slices: one ruleset can take 100ms+ to index; requests and IPC run in between.
const BUILD_SLICE_SIZE = 50
const BUILD_TASK_BUDGET_MS = 8
let taskStartedAt = performance.now()

function yieldWhenOverBudget(): Promise<void> {
  if (performance.now() - taskStartedAt < BUILD_TASK_BUDGET_MS) {
    return Promise.resolve()
  }
  return new Promise((done) =>
    setImmediate(() => {
      taskStartedAt = performance.now()
      done()
    })
  )
}

export type DnrRulesBuild = { ok: true; built: DnrBuiltRuleset } | { ok: false; error: string }

const BUILD_CANCELLED_MESSAGE = 'Rules build cancelled'

// Avoid a module-level Error sentinel: V8's unformatted stack trace pins the module-loader frames (~15 MiB).
class DnrRulesBuildCancelledError extends Error {
  constructor() {
    super(BUILD_CANCELLED_MESSAGE)
  }
}

/** `cancelled` ends the build at its next slice, e.g. once the extension it was for unloads. */
export async function buildDnrRules(
  rules: readonly unknown[],
  extensionId: string,
  source: DnrRulesetSource,
  invalidRules: DnrInvalidRulePolicy,
  cancelled?: () => boolean
): Promise<DnrRulesBuild> {
  const pause = async (): Promise<void> => {
    await yieldWhenOverBudget()
    if (cancelled?.()) {
      throw new DnrRulesBuildCancelledError()
    }
  }
  let result: Awaited<ReturnType<typeof buildDnrRulesetInSlices>>
  try {
    result = await buildDnrRulesetInSlices(
      rules,
      { extensionId, source, invalidRules },
      BUILD_SLICE_SIZE,
      pause
    )
  } catch (error) {
    if (error instanceof DnrRulesBuildCancelledError) {
      return { ok: false, error: BUILD_CANCELLED_MESSAGE }
    }
    throw error
  }
  if (!result.ok) {
    return { ok: false, error: result.error.message }
  }
  return {
    ok: true,
    built: {
      index: result.index,
      ruleCount: result.ruleCount,
      regexRuleCount: result.regexRuleCount,
      usesResponseStage: dnrRulesUseResponseStage(rules)
    }
  }
}

async function loadStaticRuleset(
  extension: Pick<Electron.Extension, 'id' | 'path'>,
  ruleset: DnrManifestRuleset
): Promise<DnrBuiltRuleset | null> {
  const file = resolveInsideExtensionDirectory(extension.path, ruleset.path)
  if (!file) {
    return null
  }
  const rules = parseJsonWithoutByteOrderMark(await readFile(file, 'utf8'))
  if (!Array.isArray(rules)) {
    return null
  }
  const result = await buildDnrRules(rules, extension.id, ruleset.source, 'warn')
  return result.ok ? result.built : null
}

type CacheEntry = { built: Promise<DnrBuiltRuleset | null>; users: number }

// Why shared: profiles that run the same extension version index each ruleset once.
const cache = new Map<string, CacheEntry>()

function cacheKey(
  extension: Pick<Electron.Extension, 'path' | 'version'>,
  rulesetId: string
): string {
  return `${extension.path}\n${extension.version}\n${rulesetId}`
}

/** Null when the ruleset file is missing or not a rule list (Chrome skips such rulesets). */
export function acquireDnrStaticRuleset(
  extension: Pick<Electron.Extension, 'id' | 'path' | 'version'>,
  ruleset: DnrManifestRuleset
): Promise<DnrBuiltRuleset | null> {
  const key = cacheKey(extension, ruleset.id)
  let entry = cache.get(key)
  if (!entry) {
    const built = loadStaticRuleset(extension, ruleset).catch((error: unknown) => {
      console.warn(`[browser-extensions] Could not load ruleset ${ruleset.id}:`, error)
      return null
    })
    entry = { built, users: 0 }
    cache.set(key, entry)
  }
  entry.users++
  return entry.built
}

export function releaseDnrStaticRuleset(
  extension: Pick<Electron.Extension, 'path' | 'version'>,
  rulesetId: string
): void {
  const key = cacheKey(extension, rulesetId)
  const entry = cache.get(key)
  if (entry && --entry.users <= 0) {
    cache.delete(key)
  }
}
