import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import type { AcpDialect, AcpDialectNotification } from './acp-dialect'

const skillMetaSchema = lazyZodSchema(() =>
  z.looseObject({
    _meta: z.looseObject({ kiro: z.looseObject({ type: z.literal('skill') }) })
  })
)

function finiteNonNegative(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function readKiroContextPercentage(kiro: object): number | undefined {
  const kind = Reflect.get(kiro, 'kind')
  if (kind !== undefined && kind !== 'context_usage') {
    return undefined
  }
  const topLevel =
    kind === 'context_usage' ? finiteNonNegative(Reflect.get(kiro, 'usagePercentage')) : undefined
  if (topLevel !== undefined) {
    return Math.round(topLevel)
  }
  const nested = Reflect.get(kiro, 'contextUsage')
  const nestedPct =
    typeof nested === 'object' && nested !== null
      ? finiteNonNegative(Reflect.get(nested, 'usagePercentage'))
      : undefined
  return nestedPct === undefined ? undefined : Math.round(nestedPct)
}

function rawKiroSessionInfo(params: unknown): object | undefined {
  if (
    typeof params !== 'object' ||
    params === null ||
    typeof Reflect.get(params, 'sessionId') !== 'string'
  ) {
    return undefined
  }
  const update = Reflect.get(params, 'update')
  if (
    typeof update !== 'object' ||
    update === null ||
    Reflect.get(update, 'sessionUpdate') !== 'session_info_update'
  ) {
    return undefined
  }
  const meta = Reflect.get(update, '_meta')
  const kiro = typeof meta === 'object' && meta !== null ? Reflect.get(meta, 'kiro') : undefined
  return typeof kiro === 'object' && kiro !== null ? kiro : undefined
}

// Kiro's V3 engine reports context only as a share of the window, read as its own TUI reads it.
function contextUsage(
  method: string,
  params: unknown,
  at: number
): AcpDialectNotification | undefined {
  if (method !== 'session/update') {
    return undefined
  }
  const kiro = rawKiroSessionInfo(params)
  const percentage = kiro ? readKiroContextPercentage(kiro) : undefined
  return percentage === undefined
    ? undefined
    : { disposition: 'map', usage: { used: { kind: 'percentage', percentage, capturedAt: at } } }
}

// Kiro's V3 engine names a diff's file with a file:// URI where ACP expects a path.
function diffPath(path: string): string {
  if (!path.startsWith('file:')) {
    return path
  }
  try {
    return fileURLToPath(path)
  } catch {
    return path
  }
}

function normalizeToolUpdate(update: ToolCallUpdate): ToolCallUpdate {
  const content = update.content
  if (!content?.some((block) => block.type === 'diff' && block.path.startsWith('file:'))) {
    return update
  }
  return {
    ...update,
    content: content.map((block) =>
      block.type === 'diff' ? { ...block, path: diffPath(block.path) } : block
    )
  }
}

export const KIRO_ACP_DIALECT: AcpDialect = {
  normalizeToolUpdate,
  notification: contextUsage,
  skillDescription: (command) =>
    skillMetaSchema.safeParse(command).success ? command.description : null,
  // Kiro runs user hooks only for ACP clients that opt in at initialize, as its own TUI does.
  clientCapabilities: { _meta: { kiro: { hooks: { enabled: true, v2: true } } } }
}
