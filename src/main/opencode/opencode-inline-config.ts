import { hasReachedAppVersion } from '#shared/app-lifecycle/identity/app-version'
import { isPlainRecord } from '#shared/validation/plain-record'

/** The plain-JSON object in `OPENCODE_CONFIG_CONTENT`; null for JSONC, malformed or non-object
 *  content, which a rewrite would lose. Empty content is an empty config. */
export function readOpenCodeInlineConfig(
  content: string | undefined
): Record<string, unknown> | null {
  let config: unknown
  try {
    config = content?.trim() ? JSON.parse(content) : {}
  } catch {
    return null
  }
  if (typeof config !== 'object' || config === null || Array.isArray(config)) {
    return null
  }
  return { ...config }
}

/** Appends `file` to the inline `instructions`, after any the user listed; null when that cannot be
 *  done without losing their configuration. */
export function withOpenCodeInstructionsFile(
  content: string | undefined,
  file: string
): string | null {
  const config = readOpenCodeInlineConfig(content)
  const listed = config?.instructions
  if (!config || (listed !== undefined && !Array.isArray(listed))) {
    return null
  }
  return JSON.stringify({ ...config, instructions: [...(listed ?? []), file] })
}

/** Disables background compaction in `OPENCODE_CONFIG_CONTENT`; null when the inline config cannot
 *  be rewritten without losing user configuration. */
export function withOpenCodeBackgroundCompactionDisabled(
  content: string | undefined
): string | null {
  const config = readOpenCodeInlineConfig(content)
  if (!config) {
    return null
  }
  const compaction = config.compaction
  if (
    compaction !== undefined &&
    (typeof compaction !== 'object' || compaction === null || Array.isArray(compaction))
  ) {
    return null
  }
  return JSON.stringify({
    ...config,
    compaction: { ...compaction, background: false }
  })
}

/** The first build checked to report `rawOutput.metadata.mcpApp`; older configs may not know the flag. */
export const OPENCODE_MCP_APPS_MIN_VERSION = '2.5.1'

/** Enables MCP Apps in `OPENCODE_CONFIG_CONTENT`; null when the inline config cannot be rewritten
 *  without losing user configuration. */
export function withOpenCodeMcpAppsEnabled(content: string | undefined): string | null {
  const config = readOpenCodeInlineConfig(content)
  if (!config) {
    return null
  }
  const experimental = config.experimental
  if (experimental !== undefined && !isPlainRecord(experimental)) {
    return null
  }
  if (experimental?.mcp_apps === true) {
    return content ?? null
  }
  return JSON.stringify({
    ...config,
    experimental: { ...experimental, mcp_apps: true }
  })
}

export const OPENCODE_BACKGROUND_COMPACTION_MIN_VERSION = '2.3.1'

export function openCodeDisabledBackgroundCompactionConfig(input: {
  agent: string
  version: string | null
  enabled: boolean
  existingContent: string | undefined
}): string | null {
  if (input.enabled || (input.agent !== 'opencode' && input.agent !== 'opencode2')) {
    return null
  }
  return input.version !== null &&
    hasReachedAppVersion(input.version, OPENCODE_BACKGROUND_COMPACTION_MIN_VERSION)
    ? withOpenCodeBackgroundCompactionDisabled(input.existingContent)
    : null
}
