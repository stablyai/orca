// Shared CLI argument parsing for core chat verbs (`find`, `check`, `read`, `post`, `react`, `edit`, `delete`).
import { randomUUID } from 'node:crypto'
import type { ConnectorActionArgs } from '#shared/connector-action-contract'
import type { CoreChatVerb } from '#shared/connectors/chat-app-registry'
import { readTextOrFileFlag } from '../arguments/command-body-input'
import {
  getOptionalPositiveIntegerFlag,
  getPresentNonBlankStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { refuseForwardedShell } from '../slack/slack-action-files'

type MessageFileReader = (path: string, cwd: string) => Promise<string>
export type CoreNonAttachVerb = Exclude<CoreChatVerb, 'attach'>

/** A message's words from --text or --text-file <path|->; words that are only blanks post nothing. */
export function readMessageText(
  flags: HandlerContext['flags'],
  cwd: string,
  required: true
): Promise<string>
export function readMessageText(
  flags: HandlerContext['flags'],
  cwd: string,
  required: boolean,
  readFileInput?: MessageFileReader
): Promise<string | undefined>
export async function readMessageText(
  flags: HandlerContext['flags'],
  cwd: string,
  required: boolean,
  readFileInput?: MessageFileReader
): Promise<string | undefined> {
  const text = await readTextOrFileFlag(flags, cwd, 'text', required, readFileInput)
  if (text !== undefined && !text.trim()) {
    throw new RuntimeClientError('invalid_argument', 'The text is empty.')
  }
  return text
}

/** Shared argument parsing for core chat verbs. */
export async function coreChatActionArgs(
  verb: CoreNonAttachVerb,
  flags: HandlerContext['flags'],
  cwd: string
): Promise<ConnectorActionArgs> {
  switch (verb) {
    case 'find': {
      const workspace = getPresentNonBlankStringFlag(flags, 'workspace')
      return workspace ? { workspace } : {}
    }
    case 'check':
      return flags.get('join') === true ? { join: true } : {}
    case 'read': {
      const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
      const before = getPresentNonBlankStringFlag(flags, 'before')
      const download = getPresentNonBlankStringFlag(flags, 'download')
      if (download) {
        const paging = [
          ...(limit !== undefined ? ['--limit'] : []),
          ...(before !== undefined ? ['--before'] : [])
        ]
        if (paging.length > 0) {
          throw new RuntimeClientError(
            'invalid_argument',
            `--download saves a file and cannot be combined with ${paging.join(', ')}.`
          )
        }
        refuseForwardedShell()
      }
      return {
        ...(limit ? { limit } : {}),
        ...(before ? { before } : {}),
        ...(download ? { download, stream: true as const } : {})
      }
    }
    case 'post':
      return { text: await readMessageText(flags, cwd, true), postId: randomUUID() }
    case 'react':
      return {
        emoji: getRequiredStringFlag(flags, 'emoji'),
        ...(flags.get('remove') === true ? { remove: true as const } : {})
      }
    case 'edit':
      return { text: await readMessageText(flags, cwd, true) }
    case 'delete':
      return {}
  }
}
