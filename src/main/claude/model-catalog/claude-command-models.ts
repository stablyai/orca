import { stripVTControlCharacters } from 'node:util'
import { assertJsonTextStructureWithinLimits } from '../../../shared/json-stream/json-text-structure-limit'
import { record, text } from '../structured/launch/claude-structured-model-catalog'
import type { AgentSessionModelOption } from '../../../shared/agent-session/options/model-catalog/agent-session-model-option'

// Stock Claude treats "models" as a prompt. Only use a wrapper's advertised listing command.
export function advertisesClaudeModelList(help: string): boolean {
  return /^[ \t]*models(?:[ \t]+\[(?:options|flags)\])?(?: {2,}|\t+)(?:show|list|print|display)\b[^\r\n]*\bmodels\b/im.test(
    stripVTControlCharacters(help)
  )
}

function modelRows(output: string): unknown[] {
  const plain = /^Available Models:[ \t]*\r?\n?([^\r\n]+)$/i.exec(output)
  if (plain) {
    return plain[1].split(',')
  }
  try {
    assertJsonTextStructureWithinLimits(output, { structuralTokens: 64 * 1024, nestingDepth: 16 })
    const parsed: unknown = JSON.parse(output)
    const rows = Array.isArray(parsed) ? parsed : (record(parsed)?.models ?? record(parsed)?.data)
    return Array.isArray(rows) ? rows : []
  } catch {
    return []
  }
}

export function parseClaudeCommandModels(stdout: string): AgentSessionModelOption[] {
  const models = new Map<string, AgentSessionModelOption>()
  for (const item of modelRows(stripVTControlCharacters(stdout).trim())) {
    const row = record(item)
    const id = text(row?.id ?? row?.value ?? item)?.trim()
    if (
      !id ||
      id.startsWith('-') ||
      /[\p{Cc}\p{Zl}\p{Zp}]/u.test(id) ||
      row?.disabled === true ||
      row?.hidden === true ||
      models.has(id)
    ) {
      continue
    }
    models.set(id, {
      id,
      label: text(row?.displayName ?? row?.display_name ?? row?.label ?? row?.name) ?? id,
      isDefault: row?.isDefault === true,
      efforts: [],
      effortsKnown: false
    })
  }
  return [...models.values()]
}
