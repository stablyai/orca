import type {
  ProviderRelayDialogSpec,
  ProviderRelayKeepSpec
} from '../protocol/daemon-provider-relay-protocol'

const MAX_KEEP_NAMES = 8
const MAX_KEEP_NAME_CHARS = 128

const keepName = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_KEEP_NAME_CHARS

const keepNames = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length <= MAX_KEEP_NAMES && value.every(keepName)

const MAX_REPLY_CHARS = 4096
/** A request that asks the person (a permission, an approval, a question, a plan to accept) is
 *  never answered for them: the daemon holds it for the app, whatever a spec says. */
const ASKS_THE_PERSON =
  /permission|approv|elicit|question|confirm|plan_mode|(?:^|[/_.])ask(?:[/_.]|$)|ask_?user/i

/** Fixed answers by method; a malformed, oversized or person-asking set answers nothing itself. */
function readReplies(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined
  }
  const entries = Object.entries(value)
  return keepNames(entries.map(([method]) => method)) &&
    !entries.some(([method]) => ASKS_THE_PERSON.test(method)) &&
    entries.every(([, reply]) => (JSON.stringify(reply)?.length ?? Infinity) <= MAX_REPLY_CHARS)
    ? Object.fromEntries(entries)
    : undefined
}

/** A malformed dialog envelope holds nothing: the agent's lines are relayed as any others. */
function readDialogs(value: unknown): ProviderRelayDialogSpec | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined
  }
  const request = 'request' in value ? value.request : undefined
  const answer = 'answer' in value ? value.answer : undefined
  const methods = 'methods' in value ? value.methods : undefined
  return keepName(request) && keepName(answer) && request !== answer && keepNames(methods)
    ? { request, answer, methods }
    : undefined
}

/** An agent line asking in the dialog envelope, under an id; not its notices or any other line. */
export function isProviderRelayDialogAsk(
  dialogs: ProviderRelayDialogSpec,
  message: Record<string, unknown>
): boolean {
  const { type, method, id } = message
  return (
    type === dialogs.request &&
    typeof method === 'string' &&
    dialogs.methods.includes(method) &&
    (typeof id === 'string' || typeof id === 'number')
  )
}

const positiveInteger = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined

/** Untrusted wire input; a malformed spec keeps nothing rather than refusing the launch. */
export function readProviderRelayKeepSpec(value: unknown): ProviderRelayKeepSpec | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const answers = 'answers' in value ? value.answers : undefined
  const lines = 'lines' in value ? value.lines : undefined
  const outstanding = 'outstanding' in value ? value.outstanding : undefined
  const requests = 'requests' in value ? value.requests : []
  const replies = 'replies' in value ? readReplies(value.replies) : undefined
  const dialogs = 'dialogs' in value ? readDialogs(value.dialogs) : undefined
  const linesWithin = positiveInteger('linesWithin' in value ? value.linesWithin : undefined)
  const maxLineBytes = positiveInteger('maxLineBytes' in value ? value.maxLineBytes : undefined)
  const note =
    'note' in value && typeof value.note === 'string' && value.note.length <= MAX_KEEP_NAME_CHARS
      ? value.note
      : undefined
  if (!keepNames(answers) || !keepNames(lines) || !keepNames(outstanding) || !keepNames(requests)) {
    return null
  }
  const named = [answers, lines, outstanding, requests, Object.keys(replies ?? {})]
  return dialogs ||
    named.some((names) => names.length > 0) ||
    (note !== undefined && note.length > 0)
    ? {
        answers,
        lines,
        ...(linesWithin === undefined ? {} : { linesWithin }),
        ...(maxLineBytes === undefined ? {} : { maxLineBytes }),
        outstanding,
        requests,
        ...(replies ? { replies } : {}),
        ...(dialogs ? { dialogs } : {}),
        ...(note === undefined ? {} : { note })
      }
    : null
}
