import type { StuckPlan } from './release-stuck-plan'
import { confirmArgv, releaseOneArgv, renderCommandArgv } from './release-stuck-commands'
import {
  PAIRING_CODE_PLACEHOLDER,
  targetLabel,
  type ReleaseStuckTarget
} from './release-stuck-target'

const SHOWN_IDS = 10
const LARGE_PLAN = 200
const WRAP = 76
const WIDTH = 80

export type PreviewInput = {
  plan: StuckPlan
  target: ReleaseStuckTarget
  run: string | undefined
  limit: number | undefined
  fallback: boolean
}

export function count(n: number): string {
  return n.toLocaleString('en-US')
}

function scopeText(run: string | undefined): string {
  return run ? `in Run ${run}` : 'in all Runs'
}

function willTry(input: PreviewInput): string {
  const candidates = input.plan.candidates.length
  const where = `on ${targetLabel(input.target)}`
  return input.limit !== undefined && input.limit < candidates
    ? `Will try to release ${count(input.limit)} of ${count(candidates)} ${where} (rest left for later).`
    : `Will try to release ${count(candidates)} ${where}.`
}

/** Word-wraps prose to 80 columns; continuation lines get `rest`. */
export function wrapText(text: string, first = '', rest = `${first}  `): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(' ')) {
    const indent = lines.length === 0 ? first : rest
    const next = line ? `${line} ${word}` : word
    if (line && indent.length + next.length > WIDTH) {
      lines.push(indent + line)
      line = word
    } else {
      line = next
    }
  }
  return line ? [...lines, (lines.length === 0 ? first : rest) + line] : lines
}

/** Up to 10 ids inline; the complete lists are in --json. */
export function idLines(ids: readonly string[], indent = '    '): string[] {
  const shown = ids.slice(0, SHOWN_IDS)
  const words =
    ids.length > SHOWN_IDS
      ? [...shown, `and ${count(ids.length - SHOWN_IDS)} more; use --json`]
      : shown
  const lines: string[] = []
  let line = ''
  for (const word of words) {
    const next = line ? `${line} ${word}` : word
    if (line && indent.length + next.length > WRAP) {
      lines.push(indent + line)
      line = word
    } else {
      line = next
    }
  }
  return line ? [...lines, indent + line] : lines
}

function skipLines(plan: StuckPlan, target: ReleaseStuckTarget): string[] {
  const lines: string[] = []
  const add = (ids: readonly string[], text: string, extra: string[] = []) => {
    if (ids.length > 0) {
      lines.push(
        ...wrapText(`${count(ids.length)} ${text}`, '  ', '    '),
        ...extra,
        ...idLines(ids)
      )
    }
  }
  const releaseOne = releaseOneArgv(target)
  add(
    plan.excluded.running_now,
    releaseOne
      ? 'running now: release each one alone with'
      : 'running now: release each one alone with worker-release --dispatch <id> and the same --pairing-code',
    releaseOne ? [`    ${renderCommandArgv(releaseOne)}`] : []
  )
  add(plan.excluded.still_working, 'still working')
  for (const [host, ids] of plan.remoteUnsupported) {
    add(ids, `on remote host ${host}: not supported yet`)
  }
  add(plan.excluded.host_unreadable, 'with unreadable host data')
  add(plan.excluded.paired_server, 'on another Orca: release them there')
  return lines.length > 0 ? ['Skipped:', ...lines] : []
}

export const CONSENT_LINES = [
  'Releasing a worker does what worker-release does:',
  '  - Closes terminals each worker opened, including its agent terminal, even if',
  '    something is still running (e.g. a dev server).',
  "  - Stops or sleeps chat workers. Every released worker's Run and workspace can",
  '    then be cleaned up as usual.',
  '  - Never closes terminals you kept open, a setup terminal that is running or',
  "    failed, or terminals Orca can't prove belong to the worker."
]

const REMOTE_WRITE_NOTE = [
  'This Orca may refuse changes outside the Run it lets you coordinate there. If it',
  'does, the command stops at the first refusal and nothing is changed for that',
  'worker.'
]

export function renderPreview(input: PreviewInput): string {
  const { plan, target, run } = input
  if (plan.total === 0) {
    return run ? `No stuck workers in Run ${run}.` : 'No stuck workers.'
  }
  const lines = [`${count(plan.total)} stuck workers ${scopeText(run)}.`, '']
  const skipped = skipLines(plan, target)
  if (plan.candidates.length === 0) {
    lines.push(`Nothing to release on ${targetLabel(target)}.`)
    return [...lines, ...(skipped.length > 0 ? ['', ...skipped] : [])].join('\n')
  }
  lines.push(
    willTry(input),
    'The list is rebuilt when you run with --yes, so the numbers can change.'
  )
  if (input.fallback) {
    lines.push('Counted on this Orca only; the list can change while it is read.')
  }
  if (target.kind !== 'local') {
    lines.push(...REMOTE_WRITE_NOTE)
  }
  if (skipped.length > 0) {
    lines.push('', ...skipped)
  }
  lines.push('', ...CONSENT_LINES, '')
  lines.push("Workers Orca can't prove have exited stay stuck; they are listed at the end.")
  if (input.limit === undefined && plan.candidates.length > LARGE_PLAN) {
    lines.push(`Tip: add --limit ${LARGE_PLAN} to release in parts.`)
  }
  const planned =
    input.limit === undefined
      ? plan.candidates.length
      : Math.min(input.limit, plan.candidates.length)
  lines.push(
    '',
    `Nothing was released or closed. To release these ${count(planned)} workers, run:`,
    `  ${renderCommandArgv(confirmArgv(target, run, input.limit))}`
  )
  if (target.kind === 'pairing') {
    lines.push(
      `Replace ${PAIRING_CODE_PLACEHOLDER} with the pairing code you used for this preview.`
    )
  }
  return lines.join('\n')
}

export function renderYesHeader(input: PreviewInput): string {
  const candidates = input.plan.candidates.length
  const planned = input.limit === undefined ? candidates : Math.min(input.limit, candidates)
  const amount =
    planned < candidates ? `${count(planned)} of ${count(candidates)}` : count(candidates)
  const where = input.target.kind === 'local' ? '' : ` on ${targetLabel(input.target)}`
  return [
    `Releasing ${amount} stuck workers ${scopeText(input.run)}${where}…`,
    '',
    ...CONSENT_LINES
  ].join('\n')
}
