import type { StructuredAgentListedSelection } from '../../native-chat/agent-session-wire/providers/structured-agent-definition'
import type { AcpDialect, AcpListedChatModel } from './acp-dialect'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import { acpErrorDataWords, type AcpAgentError } from '../transport/acp-errors'
import { parseDshModelTuple } from '#shared/agent-session/options/model-catalog/dsh-model-id'

const DSH_PROVIDER_DEFAULT_EFFORT = 'default'

const DSH_AUTH_PATTERN =
  /no api key for provider route|deepseek_api_key|api key.*missing|unauthorized|authentication required|invalid api key|not signed in/i

const DSH_ERROR_PREFIX = /^(?:Internal error:\s*)?(?:turn failed:\s*)?(?:Invalid params:\s*)?/i

// DSH's fatal MCP startup rejection; its other `mcp-client(<name>): …` rejections are not connection failures.
const DSH_MCP_CLIENT_FAILURE =
  /^[ \t]*mcp-client\(([^()\n]+)\): initial connection or tool synchronization failed/m

// DeepSeek retired these ids and serves the successor in their place; DSH stops listing them.
const DSH_RETIRED_MODELS: ReadonlyMap<string, string> = new Map([
  ['deepseek-v4-flash', 'deepseek-flash'],
  ['deepseek-v4-flash-vision-exp', 'deepseek-flash']
])

function splitDshRoute(value: string): readonly [string | null, string] {
  const tuple = parseDshModelTuple(value)
  if (tuple) {
    return tuple
  }
  const slash = value.indexOf('/')
  return slash > 0 && slash < value.length - 1
    ? [value.slice(0, slash), value.slice(slash + 1)]
    : [null, value]
}

function resolveListedDshModel(
  value: string,
  listed: readonly (string | { readonly id: string })[]
): string | null {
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

/** A saved pick of a retired model the session no longer lists runs as its listed successor. */
function resolveRetiredDshModel(
  value: string,
  listed: readonly (string | { readonly id: string })[]
): string | null {
  const [provider, model] = splitDshRoute(value)
  const successor = DSH_RETIRED_MODELS.get(model)
  const stillListed = listed.some((item) => {
    const id = typeof item === 'string' ? item : item.id
    const tuple = parseDshModelTuple(id)
    return id === value || (tuple?.[1] === model && (provider === null || tuple[0] === provider))
  })
  if (!successor || stillListed) {
    return null
  }
  return resolveListedDshModel(provider === null ? successor : `${provider}/${successor}`, listed)
}

function resolveDshModelWireId(
  value: string,
  listed: readonly (string | { readonly id: string })[]
): string | null {
  const listedMatch =
    parseDshModelTuple(value) === null ? resolveListedDshModel(value, listed) : null
  return listedMatch ?? resolveRetiredDshModel(value, listed)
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

/** DSH's file tools take the fields of the tools the chat draws a change for, under other names. */
const DSH_EDIT_TOOLS: Readonly<Record<string, string>> = { edit: 'Edit', write: 'Write' }

function normalizeToolUpdate(update: ToolCallUpdate): ToolCallUpdate {
  const name = update.title && Object.hasOwn(DSH_EDIT_TOOLS, update.title)
  return name ? { ...update, title: DSH_EDIT_TOOLS[update.title!] } : update
}

export const DSH_ACP_DIALECT: AcpDialect = {
  normalizeToolUpdate,
  clientCapabilities: { elicitation: { form: {} } },
  // DSH advertises model-specific reasoning_effort options and uses '' for Provider default.
  probesModelEfforts: 'eager',
  wireEffortValue: {
    toOrca: (value) => (value === '' ? DSH_PROVIDER_DEFAULT_EFFORT : value),
    toWire: (value) => (value === DSH_PROVIDER_DEFAULT_EFFORT ? '' : value)
  },
  // DSH ACP renders resource links directly as [resource_link name=... uri=...] references.
  linksFileMentions: true,
  // A goal's later rounds run after session/prompt resolved.
  reactiveWakeups: true,
  sendsWholeMessages: true,
  takesPromptsBetweenRounds: true,
  // DSH refuses a second prompt, so input can't end this wait; a cancel keeps its subagents running.
  inputWait: { tool: 'wait_agent', ownRoundTools: ['create_goal', 'update_goal'] },
  unlistedChatModel: resolveDshUnlistedChatModel,
  listedSelection: dshListedModelSelection,
  unknownModelOption: (error) => /^unknown model option(?::|$)/i.test(dshErrorDetail(error)),
  sessionInOtherFolder: (error) => /session cwd does not match/i.test(dshErrorMessage(error)),
  reopenRefusedKeepSession: (error) =>
    /session is already active|DSH cannot apply this permission/i.test(dshErrorMessage(error)),
  sessionLost: (error) => /unknown session:/i.test(dshErrorMessage(error)),
  authenticationRequired: (error) => DSH_AUTH_PATTERN.test(dshErrorMessage(error)),
  // Only the rejection itself: a non-fatal server's warning reaches stderr, never this reply.
  startupMcpServerFailure: (error) => DSH_MCP_CLIENT_FAILURE.exec(dshErrorDetail(error))?.[1],
  promptErrorDetail: (error) => dshErrorDetail(error) || undefined
}
