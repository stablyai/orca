import { randomUUID } from 'node:crypto'
import { stripVTControlCharacters } from 'node:util'
import type {
  Actor,
  EngineContext,
  RunFailure,
  RunnerHost,
  RunOutcome,
  RunSession,
  Ticket
} from '../contracts'
import { scrubText } from '../mcp/redaction'
import { stripControls } from '../tickets/access'

const REASON_CHARS = 200
const MESSAGE_CHARS = 8_000
const OUTPUT_LINES = 20
const OUTPUT_CHARS = 4_000

// Token shapes miss plain values, so a printed environment loses every value.
const ENV_LINE = /^([\t ]*(?:export |declare -x )?[A-Z_][A-Z0-9_]*=).+$/gm

/** Safe to store on a ticket: no terminal escapes, secrets or environment values. */
export const cleanReport = (text: string, maxLength: number): string =>
  scrubText(
    stripControls(stripVTControlCharacters(text).replace(/\r\n?/g, '\n')).replace(
      ENV_LINE,
      '$1[redacted]'
    ),
    maxLength
  ).trim()

export function reasonLine(text: string): string {
  const line = cleanReport(text, Infinity).split('\n')[0].replaceAll('\t', ' ')
  return line.length > REASON_CHARS ? `${line.slice(0, REASON_CHARS)}…` : line
}

/** Cleaned before it is cut, so a cut cannot leave half a secret unmatched. */
function lastLines(output: string): string {
  const lines = cleanReport(output, Infinity)
    .split('\n')
    .filter((line) => line.trim())
  return lines.slice(-OUTPUT_LINES).join('\n').slice(-OUTPUT_CHARS)
}

const indented = (text: string) => text.replace(/^/gm, '    ')

/** What the owner reads on a ticket whose run stopped without finishing. */
export function stopReport(
  outcome: Exclude<RunOutcome, { kind: 'done' }>,
  output: string | null
): { reason: string; comment: string } {
  const question =
    outcome.kind === 'blocked' ? cleanReport(outcome.question ?? '', MESSAGE_CHARS) : ''
  const message = cleanReport(outcome.message ?? '', MESSAGE_CHARS)
  const error = outcome.kind === 'blocked' ? lastLines(outcome.errorOutput ?? '') : ''
  const tail = lastLines(output ?? '')
  const reason = reasonLine(question || outcome.reason) || 'The run stopped without saying why'
  const sections = [
    question
      ? `The agent needs input:\n\n${question}`
      : `The run stopped: ${cleanReport(outcome.reason, MESSAGE_CHARS) || reason}`,
    ...(error ? [`Error output:\n\n${indented(error)}`] : []),
    ...(message && message !== question ? [`Last agent message:\n\n${message}`] : []),
    ...(tail ? [`Last output:\n\n${indented(tail)}`] : [])
  ]
  return { reason, comment: sections.join('\n\n') }
}

/** Only a failed command blocks a run without a person: a question or an interruption is theirs. */
const waitsForPerson = (outcome: RunOutcome): boolean =>
  outcome.kind === 'blocked' && outcome.errorOutput === undefined

/**
 * What triage may look into, or null: usage limits have their own way back, and a question already
 * says what it needs.
 */
export function unexplained(
  outcome: RunOutcome,
  { mayRequeue, ...run }: Omit<RunFailure, 'kind'>
): RunFailure | null {
  const { kind } = outcome
  if (kind === 'done' || kind === 'usage-limit' || (kind === 'blocked' && outcome.question)) {
    return null
  }
  return { ...run, kind, mayRequeue: mayRequeue && !waitsForPerson(outcome) }
}

/** Null when the runner cannot read it: a missing tail must not cost the ticket its result. */
export async function outputOf(
  runner: RunnerHost,
  session: RunSession | null
): Promise<string | null> {
  return session && runner.tail ? runner.tail(session).catch(() => null) : null
}

/** For a run the engine itself failed. Never throws: the ticket's status still has to be written. */
export async function explainError(
  context: EngineContext,
  actor: Actor,
  ticket: Ticket,
  session: RunSession | null,
  error: string,
  held: (write: () => Promise<unknown>) => Promise<unknown>
): Promise<void> {
  const output = await outputOf(context.runner, session)
  const { comment } = stopReport({ kind: 'crash', cost: 0, reason: error }, output)
  const id = randomUUID()
  await held(() => context.tickets.comment(actor, ticket.id, comment, id)).catch(
    (unposted: unknown) =>
      console.error(`[dispatcher] could not explain ticket ${ticket.number}`, unposted)
  )
}
