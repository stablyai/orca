import { readFile } from 'node:fs/promises'
import { getPresentStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { callerChat } from '../automations/automation-caller-chat'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { localFile } from '../slack/slack-action-files'
import { findBot } from './bot'

const GENERATE_TIMEOUT_MS = 6 * 60_000
// What one request to a paired host carries once base64 encoded.
const MAX_REMOTE_IMAGE_BYTES = 560 * 1024

export const BOT_AVATAR_HANDLERS: Record<string, CommandHandler> = {
  'bot avatar set': async ({ flags, client, cwd, json }) => {
    const description = getPresentStringFlag(flags, 'describe')
    const path = getPresentStringFlag(flags, 'file')
    if ((description === undefined) === (path === undefined)) {
      throw new RuntimeClientError('invalid_argument', 'Pass --describe <text> or --file <path>.')
    }
    const selector = getPresentStringFlag(flags, 'bot')
    const botId = selector ? (await findBot(client, selector)).id : undefined
    let picture: { description?: string; path?: string; image?: string } = { description }
    if (path !== undefined) {
      const file = await localFile(cwd, path)
      if (!client.isRemote) {
        picture = { path: file.path }
      } else if (file.size > MAX_REMOTE_IMAGE_BYTES) {
        throw new RuntimeClientError(
          'invalid_argument',
          `${file.name} is too large to send to a paired server; shrink it to 560 KB or less (512 px is enough).`
        )
      } else {
        picture = { image: (await readFile(file.path)).toString('base64') }
      }
    }
    const result = await client.call<{ botName: string; generatedBy: string | null }>(
      'bots.avatar.set',
      { ...(client.isRemote ? {} : callerChat()), ...(botId ? { botId } : {}), ...picture },
      { timeoutMs: GENERATE_TIMEOUT_MS }
    )
    printResult(result, json, (value) =>
      value.generatedBy
        ? `Made a new picture with ${value.generatedBy} and set it for ${value.botName}.`
        : `Set ${value.botName}'s picture.`
    )
  }
}
