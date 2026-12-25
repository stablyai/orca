// `orca question …`: what an agent asks its owner. The host verifies the calling session, so no session flag
// is sent. Each kind is one row at the end; its RPC namespace is its shared spec.
import {
  OWNER_INBOX_KIND_SPECS,
  type OwnerInboxEntry,
  type OwnerInboxKind
} from '../../shared/owner-inbox/owner-inbox-entry'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { readTextOrFileFlag } from '../arguments/command-body-input'
import { printResult } from '../output/command-result-output'
import { askRepliesFromFlags } from '../bots/bot-item-ask-flags'
import { INBOX_FORMAT_HINT, needsInboxFormatHint } from '../../shared/owner-inbox/inbox-plain-text'

type CliKind<K extends OwnerInboxKind> = {
  kind: K
  /** The flag the entry's text comes in. */
  textFlag: string
  /** Takes `--option`/`--recommended` quick replies. */
  replies: boolean
  /** Takes a `--note` on remove. */
  removeNote: boolean
}

// Accepted as sent; a long plain text only earns a one-line nudge on stderr, after the id.
function hintIfPlain(text: string | undefined): void {
  if (needsInboxFormatHint(text)) {
    process.stderr.write(`${INBOX_FORMAT_HINT}\n`)
  }
}

function optional(name: string, value: string | undefined): Record<string, string> {
  return value === undefined ? {} : { [name]: value }
}

function formatEntry(entry: OwnerInboxEntry): string {
  return `${entry.id}  ${entry.state}  ${entry.title}`
}

function formatListed(entry: OwnerInboxEntry): string {
  return entry.kind === 'question' && entry.answerText !== null
    ? `${formatEntry(entry)}\n  Answer: ${entry.answerText}`
    : formatEntry(entry)
}

function kindHandlers<K extends OwnerInboxKind>({
  kind,
  textFlag,
  replies,
  removeNote
}: CliKind<K>): Record<string, CommandHandler> {
  const { plural } = OWNER_INBOX_KIND_SPECS[kind]
  type One = Record<K, OwnerInboxEntry>
  type All = Record<(typeof OWNER_INBOX_KIND_SPECS)[K]['plural'], OwnerInboxEntry[]>
  const askOf = (flags: HandlerContext['flags']) => {
    const ask = replies ? askRepliesFromFlags(flags) : undefined
    return ask ? { ask } : {}
  }
  return {
    [`${kind} add`]: async ({ client, flags, cwd, json }) => {
      const title = getRequiredStringFlag(flags, 'title')
      const ask = askOf(flags)
      const text = await readTextOrFileFlag(flags, cwd, textFlag, false)
      const response = await client.call<One>(`${plural}.add`, {
        title,
        ...optional(textFlag, text),
        ...ask
      })
      printResult(response, json, (result) => result[kind].id)
      hintIfPlain(text)
    },
    [`${kind} update`]: async ({ client, flags, cwd, json }) => {
      const title = getOptionalStringFlag(flags, 'title')
      const ask = askOf(flags)
      const response = await client.call<One>(`${plural}.update`, {
        id: getRequiredStringFlag(flags, 'id'),
        ...optional('title', title),
        ...optional(textFlag, await readTextOrFileFlag(flags, cwd, textFlag, false)),
        ...ask
      })
      printResult(response, json, (result) => formatEntry(result[kind]))
    },
    [`${kind} remove`]: async ({ client, flags, cwd, json }) => {
      const response = await client.call<One>(`${plural}.remove`, {
        id: getRequiredStringFlag(flags, 'id'),
        ...(removeNote ? optional('note', await readTextOrFileFlag(flags, cwd, 'note', false)) : {})
      })
      printResult(response, json, (result) => formatEntry(result[kind]))
    },
    [`${kind} list`]: async ({ client, flags, json }) => {
      const response = await client.call<All>(
        `${plural}.list`,
        flags.has('all') ? { all: true } : {}
      )
      printResult(response, json, (result) => {
        const entries: OwnerInboxEntry[] = result[plural]
        return entries.length === 0 ? `No ${plural}.` : entries.map(formatListed).join('\n')
      })
    }
  }
}

export const QUESTION_HANDLERS = kindHandlers({
  kind: 'question',
  textFlag: 'context',
  replies: true,
  removeNote: true
})
