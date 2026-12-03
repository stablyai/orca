import type { AcpDialect, AcpListedChatModel } from './acp-dialect'
import { acpErrorDataWords, type AcpAgentError } from '../transport/acp-errors'

const DSH_PROVIDER_DEFAULT_EFFORT = 'default'

const DSH_AUTH_PATTERN =
  /no api key for provider route|deepseek_api_key|api key.*missing|unauthorized|authentication required|invalid api key|not signed in/i

const DSH_ERROR_PREFIX = /^(?:Internal error:\s*)?(?:turn failed:\s*)?(?:Invalid params:\s*)?/i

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

/** Resolves CLI-style `provider/model` or an unambiguous bare model id to DSH's JSON tuple id. */
export function resolveDshUnlistedChatModel(
  value: string,
  listed: readonly string[]
): AcpListedChatModel | null {
  const slash = value.indexOf('/')
  if (slash > 0 && slash < value.length - 1) {
    const wireId = JSON.stringify([value.slice(0, slash), value.slice(slash + 1)])
    if (listed.includes(wireId)) {
      return { model: wireId, fastMode: 'false', thinking: 'false' }
    }
  }
  const bareMatches = listed.filter((entry) => parseDshModelTuple(entry)?.[1] === value)
  if (bareMatches.length === 1) {
    return { model: bareMatches[0], fastMode: 'false', thinking: 'false' }
  }
  return null
}

function dshErrorMessage(error: AcpAgentError): string {
  return [error.message, acpErrorDataWords(error.data)].filter(Boolean).join(': ')
}

export const DSH_ACP_DIALECT: AcpDialect = {
  // DSH advertises model-specific reasoning_effort options and uses '' for Provider default.
  probesModelEfforts: true,
  wireEffortValue: {
    toOrca: (value) => (value === '' ? DSH_PROVIDER_DEFAULT_EFFORT : value),
    toWire: (value) => (value === DSH_PROVIDER_DEFAULT_EFFORT ? '' : value)
  },
  // DSH ACP renders resource links directly as [resource_link name=... uri=...] references.
  linksFileMentions: true,
  unlistedChatModel: resolveDshUnlistedChatModel,
  sessionInOtherFolder: (error) => /session cwd does not match/i.test(dshErrorMessage(error)),
  reopenRefusedKeepSession: (error) => /session is already active/i.test(dshErrorMessage(error)),
  sessionLost: (error) => /unknown session:/i.test(dshErrorMessage(error)),
  authenticationRequired: (error) => DSH_AUTH_PATTERN.test(dshErrorMessage(error)),
  promptErrorDetail: (error) => {
    const cleaned = dshErrorMessage(error).replace(DSH_ERROR_PREFIX, '').trim()
    return cleaned || undefined
  }
}
