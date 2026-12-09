import { parse as parseToml } from 'smol-toml'
import { isRecord } from '../../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import {
  createTomlLineScanState,
  getTomlTableHeader,
  isTomlStructuralLine,
  parseTomlSingleLineStringValue,
  parseTomlStringValue,
  updateTomlLineScanState
} from '../../configuration/toml/config-toml-line-scan'

// Codex's built-in non-OpenAI providers; config cannot opt them into OpenAI auth.
const BUILT_IN_PROVIDERS_WITHOUT_OPENAI_AUTH = new Set([
  'amazon-bedrock',
  'amazon-bedrock-runtime',
  'gcp',
  'ollama',
  'lmstudio'
])

/** Whether the root model_provider authenticates without an OpenAI API key or ChatGPT login. */
export function codexModelProviderSkipsOpenAiAuth(config: string): boolean {
  const provider = readCodexTopLevelModelProvider(config)
  if (!provider || provider === 'openai') {
    return false
  }
  if (BUILT_IN_PROVIDERS_WITHOUT_OPENAI_AUTH.has(provider)) {
    return true
  }
  // Codex defaults requires_openai_auth to false for [model_providers.<id>] tables.
  try {
    const providers = parseToml(config).model_providers
    const table = isRecord(providers) ? providers[provider] : undefined
    return isRecord(table) && table.requires_openai_auth !== true
  } catch {
    return false
  }
}

// Only root model_provider pins every OAuth login; profile/provider-table keys are not global.
export function readCodexTopLevelModelProvider(config: string): string | null {
  let state = createTomlLineScanState()
  let lineOffset = 0
  while (lineOffset <= config.length) {
    const lineEnd = config.indexOf('\n', lineOffset)
    const line = config.slice(lineOffset, lineEnd === -1 ? config.length : lineEnd)
    if (isTomlStructuralLine(state)) {
      if (getTomlTableHeader(line)) {
        return null
      }
      const valueOffset = getModelProviderValueOffset(line)
      if (valueOffset !== null) {
        return parseTomlStringValue(config, lineOffset + valueOffset)?.value ?? null
      }
    }
    state = updateTomlLineScanState(state, line)
    lineOffset += line.length + 1
  }
  return null
}

function getModelProviderValueOffset(line: string): number | null {
  let index = 0
  while (line[index] === ' ' || line[index] === '\t') {
    index += 1
  }

  if (line.startsWith('model_provider', index)) {
    index += 'model_provider'.length
  } else {
    const parsedKey = parseTomlSingleLineStringValue(line, index)
    if (parsedKey?.value !== 'model_provider') {
      return null
    }
    index = parsedKey.end
  }

  while (line[index] === ' ' || line[index] === '\t') {
    index += 1
  }
  return line[index] === '=' ? index + 1 : null
}
