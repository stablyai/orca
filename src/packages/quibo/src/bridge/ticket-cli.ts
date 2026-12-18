import path from 'node:path'
import { runProcess } from '@orca/process-host'
import { z } from 'zod'

const DEFAULT_TIMEOUT_MS = 20_000
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024
// Any project's prefix; the engine decides which ids exist.
const TICKET_ID = /^[A-Z][A-Z0-9]*-\d+$/

const strings = z.array(z.string()).default([])

const listRowSchema = z.union([
  z.looseObject({ ticket: z.string(), unreadable: z.literal(true) }),
  z.looseObject({
    ticket: z.string(),
    title: z.string().nullish(),
    phase: z.string().nullish(),
    prs: strings,
    waitsOn: strings,
    blockedBy: strings,
    humanGates: strings,
    problems: strings,
    stale: z.string().nullish()
  })
])

const stateSchema = z.looseObject({
  phase: z.string().nullish(),
  title: z.string().nullish()
})

const statusRowSchema = z.looseObject({
  id: z.string(),
  stage: z.string(),
  waiting_on: z.array(z.looseObject({ who: z.string().nullish(), why: z.string().nullish() })),
  warnings: z.array(z.unknown())
})

const statusSchema = z.looseObject({
  checked_at: z.string().nullish(),
  active: z.array(statusRowSchema),
  parked: z.array(statusRowSchema),
  warnings: z.number()
})

export type TicketListRow = z.infer<typeof listRowSchema>
export type TicketState = z.infer<typeof stateSchema>
export type TicketStatus = z.infer<typeof statusSchema>

export type TicketCliErrorKind =
  | 'invalid-argument'
  | 'refused'
  | 'usage-or-not-found'
  | 'timeout'
  | 'output'
  | 'failed'

export class TicketCliError extends Error {
  constructor(
    readonly kind: TicketCliErrorKind,
    message: string
  ) {
    super(message)
    this.name = 'TicketCliError'
  }
}

export type TicketCliOptions = {
  /** Root of the factory engine checkout. */
  engineRoot: string
  python?: string
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
}

/** Read-only subcommands only: every other ticket.py command writes engine state. */
export type TicketCli = {
  list: () => Promise<TicketListRow[]>
  show: (ticketId: string) => Promise<TicketState>
  status: () => Promise<TicketStatus>
}

export function createTicketCli(options: TicketCliOptions): TicketCli {
  const python = options.python ?? (process.platform === 'win32' ? 'python' : 'python3')
  const script = path.join(options.engineRoot, 'tools', 'ticket', 'ticket.py')

  async function run<T>(args: readonly string[], schema: z.ZodType<T>): Promise<T> {
    const result = await runProcess({
      program: python,
      args: ['-I', script, ...args],
      cwd: options.engineRoot,
      env: options.env,
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxOutputBytes: MAX_OUTPUT_BYTES,
      killOnOutputLimit: true
    })
    const command = `ticket.py ${args.join(' ')}`
    if (result.timedOut) {
      throw new TicketCliError('timeout', `${command} timed out`)
    }
    if (result.outputTruncated) {
      throw new TicketCliError('output', `${command} printed more than the output limit`)
    }
    if (result.code !== 0) {
      const kind =
        result.code === 1 ? 'refused' : result.code === 2 ? 'usage-or-not-found' : 'failed'
      throw new TicketCliError(kind, result.stderr.trim() || `${command} exited ${result.code}`)
    }
    let json: unknown
    try {
      json = JSON.parse(result.stdout)
    } catch {
      throw new TicketCliError('output', `${command} did not print JSON`)
    }
    const parsed = schema.safeParse(json)
    if (!parsed.success) {
      throw new TicketCliError('output', `${command}: ${z.prettifyError(parsed.error)}`)
    }
    return parsed.data
  }

  return {
    list: () => run(['resume', '--json'], z.array(listRowSchema)),
    show: async (ticketId) => {
      // Why: an id such as `--help` or `../x` must never reach argv.
      if (!TICKET_ID.test(ticketId)) {
        throw new TicketCliError('invalid-argument', `not a ticket id: ${JSON.stringify(ticketId)}`)
      }
      return run(['show', ticketId], stateSchema)
    },
    status: () => run(['view', '--json'], statusSchema)
  }
}
