import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import type { AcpAgentError } from '../transport/acp-errors'
import type { AcpDialect, AcpDialectNotification } from './acp-dialect'

const skillMetaSchema = lazyZodSchema(() =>
  z.looseObject({
    _meta: z.looseObject({ kiro: z.looseObject({ type: z.literal('skill') }) })
  })
)

const UsagePercentage = lazyZodSchema(() => z.number().finite().nonnegative())

const kiroContextUsageEnvelopeSchema = lazyZodSchema(() =>
  z.object({
    sessionId: z.string(),
    update: z.object({
      sessionUpdate: z.literal('session_info_update'),
      _meta: z.object({
        kiro: z.object({
          kind: z.unknown().optional(),
          usagePercentage: UsagePercentage.optional().catch(undefined),
          contextUsage: z
            .object({ usagePercentage: UsagePercentage.optional().catch(undefined) })
            .optional()
            .catch(undefined)
        })
      })
    })
  })
)

// Kiro's V3 engine reports context only as a share of the window, read as its own TUI reads it.
function contextUsage(
  method: string,
  params: unknown,
  at: number
): AcpDialectNotification | undefined {
  if (method !== 'session/update') {
    return undefined
  }
  const kiro = kiroContextUsageEnvelopeSchema.safeParse(params).data?.update._meta.kiro
  if (!kiro || (kiro.kind !== undefined && kiro.kind !== 'context_usage')) {
    return undefined
  }
  const raw =
    kiro.kind === 'context_usage'
      ? (kiro.usagePercentage ?? kiro.contextUsage?.usagePercentage)
      : kiro.contextUsage?.usagePercentage
  return raw === undefined
    ? undefined
    : {
        disposition: 'map',
        usage: { used: { kind: 'percentage', percentage: Math.round(raw), capturedAt: at } }
      }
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

// kiro-cli reports model errors as -32000; only its unauthenticated registry error is a sign-out.
function modelErrorWithoutSignOut(error: AcpAgentError): boolean {
  if (
    error.code !== -32000 ||
    typeof error.data !== 'object' ||
    error.data === null ||
    !('retryErrorType' in error.data) ||
    typeof error.data.retryErrorType !== 'string'
  ) {
    return false
  }
  const errorType = 'errorType' in error.data ? error.data.errorType : undefined
  return errorType !== 'ModelRegistryUnauthenticatedError'
}

export const KIRO_ACP_DIALECT: AcpDialect = {
  authenticationRequired: (error) => error.code === -32000 && !modelErrorWithoutSignOut(error),
  sessionAuthenticationRequired: (error) => !modelErrorWithoutSignOut(error),
  reopenRefusedKeepSession: modelErrorWithoutSignOut,
  normalizeToolUpdate,
  notification: contextUsage,
  skillDescription: (command) =>
    skillMetaSchema.safeParse(command).success ? command.description : null,
  // Kiro runs user hooks only for ACP clients that opt in at initialize, as its own TUI does.
  clientCapabilities: { _meta: { kiro: { hooks: { enabled: true, v2: true } } } }
}
