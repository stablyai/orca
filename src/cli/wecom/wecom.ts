// `orca wecom`: chat verbs plus office discovery (`tools`) and API invocation (`call`).
import { describeQuoteStrippedJsonFlag } from '../arguments/quote-stripped-json-flag'
import {
  getPresentNonBlankStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { coreChatActionArgs, createChatAppHandlers } from '../chat-apps/chat-app-cli'
import type { CommandHandler } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { isRecord } from '#shared/validation/record'
import { formatWeComCallResult, formatWeComToolsResult } from './wecom-office-format'

type OfficeVerb = 'tools' | 'call'

function parseParamsJson(
  flags: Map<string, string | boolean>
): Record<string, unknown> | undefined {
  const keys = ['data', 'args', 'params'].filter((key) => flags.has(key))
  if (keys.length > 1) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass only one of --data, --args, or --params.'
    )
  }
  const raw = keys.length === 1 ? flags.get(keys[0]!) : undefined
  if (raw === undefined) {
    return undefined
  }
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new RuntimeClientError('invalid_argument', `--${keys[0]} requires a JSON object string.`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new RuntimeClientError(
      'invalid_argument',
      describeQuoteStrippedJsonFlag(keys[0]!, raw) ?? `--${keys[0]} is not valid JSON.`
    )
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--${keys[0]} must be a JSON object, not an array or primitive.`
    )
  }
  return isRecord(parsed) ? parsed : {}
}

export const WECOM_HANDLERS: Record<string, CommandHandler> = createChatAppHandlers<OfficeVerb>({
  source: 'wecom',
  command: 'wecom',
  verbs: ['find', 'post', 'attach'],
  extraVerbs: ['tools', 'call'],
  attachMode: 'local-file',
  refOf: (verb, flags, refFlag) => {
    if (verb === 'tools') {
      return undefined
    }
    if (verb === 'call') {
      return getPresentNonBlankStringFlag(flags, 'path') ?? getRequiredStringFlag(flags, 'method')
    }
    return verb === 'find'
      ? getPresentStringFlag(flags, refFlag)
      : getRequiredStringFlag(flags, refFlag)
  },
  actionArgs: async (verb, flags, cwd) => {
    if (verb !== 'tools' && verb !== 'call') {
      return coreChatActionArgs(verb, flags, cwd)
    }
    const workspace = getPresentNonBlankStringFlag(flags, 'workspace')
    if (verb === 'tools') {
      const service = getPresentNonBlankStringFlag(flags, 'service')
      return {
        ...(workspace ? { workspace } : {}),
        ...(service ? { service } : {}),
        ...(flags.get('refresh') === true ? { refresh: true } : {})
      }
    }
    if (verb === 'call') {
      const service = getPresentNonBlankStringFlag(flags, 'service')
      const params = parseParamsJson(flags)
      return {
        ...(workspace ? { workspace } : {}),
        ...(service ? { service } : {}),
        ...(params ? { params } : {})
      }
    }
    return workspace ? { workspace } : {}
  },
  formatResult: (verb, result) => {
    const record: Record<string, unknown> = isRecord(result) ? result : {}
    if (verb === 'tools') {
      return formatWeComToolsResult(record)
    }
    if (verb === 'call') {
      return formatWeComCallResult(record)
    }
    return result.target ? `${result.target.ref}  ${result.target.label}` : 'Done.'
  }
})
