import { acpNotificationEnvelopeSchema } from '../protocol/acp-session-events'
import type { StructuredAgentListedSelection } from '../../native-chat/agent-session-wire/providers/structured-agent-definition'
import type { AcpDialect, AcpListedChatModel } from './acp-dialect'
import { acpErrorDataWords, type AcpAgentError } from '../transport/acp-errors'

const DSH_PROVIDER_DEFAULT_EFFORT = 'default'

const DSH_AUTH_PATTERN =
  /no api key for provider route|deepseek_api_key|api key.*missing|unauthorized|authentication required|invalid api key|not signed in/i

const DSH_ERROR_PREFIX = /^(?:Internal error:\s*)?(?:turn failed:\s*)?(?:Invalid params:\s*)?/i

// DSH's fatal MCP startup rejection; its other `mcp-client(<name>): …` rejections are not connection failures.
const DSH_MCP_CLIENT_FAILURE =
  /^[ \t]*mcp-client\(([^()\n]+)\): initial connection or tool synchronization failed/m

function parseDshModelTuple(wireId: string): readonly [string, string] | null {
  if (!wireId.startsWith('[')) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(wireId)
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === 'string' &&
      typeof parsed[1] === 'string'
    ) {
      return [parsed[0], parsed[1]]
    }
  } catch {
    return null
  }
  return null
}

function resolveDshModelWireId(
  value: string,
  listed: readonly (string | { readonly id: string })[]
): string | null {
  if (parseDshModelTuple(value) !== null) {
    return null
  }
  const slash = value.indexOf('/')
  const qualifiedWireId =
    slash > 0 && slash < value.length - 1
      ? JSON.stringify([value.slice(0, slash), value.slice(slash + 1)])
      : null
  let bareMatch: string | null = null
  let bareAmbiguous = false
  for (const item of listed) {
    const entry = typeof item === 'string' ? item : item.id
    if (entry === value) {
      return null
    }
    if (qualifiedWireId !== null && entry === qualifiedWireId) {
      return entry
    }
    if (
      !bareAmbiguous &&
      (entry.includes(value) || entry.includes('\\')) &&
      parseDshModelTuple(entry)?.[1] === value
    ) {
      if (bareMatch !== null) {
        bareAmbiguous = true
        bareMatch = null
        if (qualifiedWireId === null) {
          break
        }
      } else {
        bareMatch = entry
      }
    }
  }
  return bareMatch
}

/** Resolves CLI-style `provider/model` or an unambiguous bare model id to DSH's JSON tuple id. */
export function resolveDshUnlistedChatModel(
  value: string,
  listed: readonly (string | { readonly id: string })[]
): AcpListedChatModel | null {
  const wireId = resolveDshModelWireId(value, listed)
  return wireId ? { model: wireId, fastMode: 'false', thinking: 'false' } : null
}

/** Resolves a seeded `provider/model` or unique bare model id to the listed JSON tuple for pickers. */
export const dshListedModelSelection: StructuredAgentListedSelection = (options, listed) => {
  const model = options.model
  if (!model || listed.length === 0) {
    return null
  }
  const wireId = resolveDshModelWireId(model, listed)
  return wireId ? { ...options, model: wireId } : null
}

function dshErrorMessage(error: AcpAgentError): string {
  return [error.message, acpErrorDataWords(error.data)].filter(Boolean).join(': ')
}

function dshErrorDetail(error: AcpAgentError): string {
  return dshErrorMessage(error).replace(DSH_ERROR_PREFIX, '').trim()
}

export const DSH_ACP_DIALECT: AcpDialect = {
  dshOutput: true,
  notification(method, params) {
    if (
      method === 'session/update' &&
      acpNotificationEnvelopeSchema.safeParse(params).data?.update.sessionUpdate ===
        'agent_thought_chunk'
    ) {
      return { disposition: 'ignore' }
    }
    return undefined
  },
  clientCapabilities: { elicitation: { form: {} } },
  // DSH advertises model-specific reasoning_effort options and uses '' for Provider default.
  probesModelEfforts: 'eager',
  wireEffortValue: {
    toOrca: (value) => (value === '' ? DSH_PROVIDER_DEFAULT_EFFORT : value),
    toWire: (value) => (value === DSH_PROVIDER_DEFAULT_EFFORT ? '' : value)
  },
  // DSH ACP renders resource links directly as [resource_link name=... uri=...] references.
  linksFileMentions: true,
  unlistedChatModel: resolveDshUnlistedChatModel,
  listedSelection: dshListedModelSelection,
  sessionInOtherFolder: (error) => /session cwd does not match/i.test(dshErrorMessage(error)),
  reopenRefusedKeepSession: (error) => /session is already active/i.test(dshErrorMessage(error)),
  sessionLost: (error) => /unknown session:/i.test(dshErrorMessage(error)),
  authenticationRequired: (error) => DSH_AUTH_PATTERN.test(dshErrorMessage(error)),
  // Only the rejection itself: a non-fatal server's warning reaches stderr, never this reply.
  startupMcpServerFailure: (error) => DSH_MCP_CLIENT_FAILURE.exec(dshErrorDetail(error))?.[1],
  promptErrorDetail: (error) => dshErrorDetail(error) || undefined
}
