import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse as parseJsonc, type ParseError } from 'jsonc-parser'
import type { AgentModelCatalogConfiguredChoice } from '../native-chat/agent-model-catalog/agent-model-catalog-configured-row'
import { isDroidEffortLevel } from '../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-droid'

type DroidSettingsDefaults = {
  model?: string
  effort?: string
}

function plainObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

function trimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function normalizedEffort(value: unknown): string | undefined {
  const raw = trimmedString(value)?.toLowerCase()
  return raw && isDroidEffortLevel(raw) ? raw : undefined
}

function extractDroidSettingsDefaults(parsed: Record<string, unknown>): DroidSettingsDefaults {
  const sessionDefaults = plainObject(parsed.sessionDefaultSettings)
  const model = trimmedString(parsed.model) ?? trimmedString(sessionDefaults?.model)
  const effort =
    normalizedEffort(parsed.reasoningEffort) ?? normalizedEffort(sessionDefaults?.reasoningEffort)
  return {
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {})
  }
}

async function readDroidSettingsFile(path: string): Promise<DroidSettingsDefaults | null> {
  let raw: string
  try {
    raw = await readFile(path, 'utf8')
  } catch {
    return null
  }
  const errors: ParseError[] = []
  const parsed = plainObject(
    parseJsonc(raw.replace(/^\uFEFF/, ''), errors, { allowTrailingComma: true })
  )
  return errors.length === 0 && parsed ? extractDroidSettingsDefaults(parsed) : null
}

/** Reads account-level model and reasoningEffort from `.factory/settings*.json` without sync FS. */
export async function readDroidConfiguredDefault(
  accountHomePath: string
): Promise<AgentModelCatalogConfiguredChoice | undefined> {
  const factoryDir = join(accountHomePath, '.factory')
  const [base, local] = await Promise.all([
    readDroidSettingsFile(join(factoryDir, 'settings.json')),
    readDroidSettingsFile(join(factoryDir, 'settings.local.json'))
  ])
  const model = local?.model ?? base?.model
  if (!model) {
    return undefined
  }
  const effort = local?.effort ?? base?.effort
  return {
    modelId: model,
    ...(effort ? { effort } : {})
  }
}
