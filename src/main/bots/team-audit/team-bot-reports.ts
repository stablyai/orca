// Tells a team's audit log who got or lost a bot shared with the team. A line waits in an owner-only file,
// over restarts, until the server has it. The change it tells of never waits for it.
import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { CONNECTOR_CLIENT_LIMITS } from '#shared/connectors/connector-client-limits'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { isFileMissing } from '#shared/errors/errno-code'
import { connectorRetryDelayMs } from '../../connector-cloud/connector-outbox'
import type {
  ConnectorFailure,
  ConnectorResult
} from '../../connector-cloud/connector-cloud-request'
import { CoalescingFileWriter } from '../../filesystem/coalescing-file-writer'
import { writeOwnerOnlyFileDurable } from '../../filesystem/owner-only-durable-file-write'
import { MAX_COUNT, teamBotEvent, TeamBotEventSchema } from './team-bot-changes'

const PATH = '/v1/connector/team-events'
/** The server takes this many at once. */
const BATCH = 10
const MAX_LINES = 1_000
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
const RETRY_MAX_MS = 60 * 60 * 1000

const TeamBotLineSchema = lazyZodSchema(() =>
  z.object({
    /** The bot's owner, as whom alone it is sent. */
    account: z.string().min(1),
    orgId: z.string().min(1),
    bot: z.object({
      id: z
        .string()
        .max(128)
        .regex(/^[A-Za-z0-9_.:-]+$/),
      name: z.string().max(CONNECTOR_CLIENT_LIMITS.maxDisplayTextLength)
    }),
    event: TeamBotEventSchema
  })
)
type TeamBotLine = z.infer<typeof TeamBotLineSchema>

const LinesFile = lazyZodSchema(() => z.object({ v: z.literal(1), lines: z.array(z.unknown()) }))

const saysLost = ({ event }: TeamBotLine): boolean => event.action === 'entries_lost'
const lostIn = (line: TeamBotLine): number => (saysLost(line) ? (line.event.count ?? 1) : 1)

const lostLine = (line: Omit<TeamBotLine, 'event'>, lost: number, now: number): TeamBotLine => ({
  ...line,
  event: teamBotEvent({ action: 'entries_lost', count: Math.min(lost, MAX_COUNT) }, now)
})

/** The line as the server can read it. Any other, as one a newer Orca wrote, is given up alone. */
function readableLine(value: unknown, now: number): TeamBotLine[] {
  const line = TeamBotLineSchema.safeParse(value)
  if (line.success) {
    return [line.data]
  }
  const whose = TeamBotLineSchema.omit({ event: true }).safeParse(value)
  return whose.success ? [lostLine(whose.data, 1, now)] : []
}

const botKey = ({ account, orgId, bot }: TeamBotLine): string =>
  JSON.stringify([account, orgId, bot.id])
const batchKey = (line: TeamBotLine): string => JSON.stringify([botKey(line), line.bot.name])

/** The lines still worth sending, and for each bot one that says how many were given up: `max` in all. */
function withinLimits(
  lines: readonly TeamBotLine[],
  now: number,
  max: number
): readonly TeamBotLine[] {
  const isOld = ({ event }: TeamBotLine) => now - event.at > MAX_AGE_MS
  if (lines.length <= max && !lines.some(isOld)) {
    return lines
  }
  const forLost = Math.min(new Set(lines.map(botKey)).size, max / 2)
  const fresh = lines.filter((line) => !isOld(line) && !saysLost(line))
  const kept = new Set(fresh.slice(forLost - max))
  const lost = new Map<string, TeamBotLine>()
  // An old line that says so ends with nothing in its place.
  for (const line of lines.filter((one) => !kept.has(one) && !(saysLost(one) && isOld(one)))) {
    const before = lost.get(botKey(line))
    const only = before === undefined && saysLost(line)
    lost.set(
      botKey(line),
      only ? line : lostLine(line, (before ? lostIn(before) : 0) + lostIn(line), now)
    )
  }
  return [...kept, ...[...lost.values()].slice(-forLost)]
}

/** A refusal that stays one: the account is not on that team, or the server can't read the lines. */
const refusedForGood = ({ status, error }: ConnectorFailure): boolean =>
  (status === 403 && error === 'not_on_team') || (status === 400 && error === 'invalid_request')

export class TeamBotReports {
  private lines: readonly TeamBotLine[] = []
  private loading: Promise<void> | null = null
  private loaded = false
  private path: string | null = null
  private readonly writer = new CoalescingFileWriter<readonly TeamBotLine[]>(async (lines) => {
    try {
      await writeOwnerOnlyFileDurable(this.file(), JSON.stringify({ v: 1, lines }))
      return true
    } catch (error) {
      console.warn('[bots] could not save what the team’s audit log is still to be told', error)
      return false
    }
  })
  private sending: Promise<void> | null = null
  private failures = 0
  private retry: ReturnType<typeof setTimeout> | undefined
  private stopped = false
  private readonly unsaved = new Set<Promise<void>>()
  /** The ids of a request on its way: the server may have them, so none of them is given up now. */
  private onTheWay: ReadonlySet<string> = new Set()
  /** Lines the server refused together: each is sent alone, so only the one it can't read is given up. */
  private alone: ReadonlySet<string> = new Set()

  constructor(
    private readonly deps: {
      /** Resolved on first use: the profile folder is not known when the runtime is built. */
      file: () => string
      /** Whether team bots are on; off, nothing is kept or sent. */
      on: () => boolean
      cloud: () => {
        signedInAccount: () => string | null
        call: (
          path: string,
          body: unknown,
          schema: z.ZodUndefined
        ) => Promise<ConnectorResult<undefined>>
      } | null
    }
  ) {}

  isOn(): boolean {
    return this.deps.on()
  }

  add(lines: readonly TeamBotLine[]): void {
    if (lines.length > 0 && this.deps.on()) {
      const now = Date.now()
      this.keep([...this.lines, ...lines.flatMap((line) => readableLine(line, now))])
      // A wait the server asked for stays one.
      if (!this.retry && !this.stopped) {
        void this.send()
      }
    }
  }

  /** Adds them once what they tell of is saved; never if that fails. */
  addOnce(saved: Promise<void>, lines: readonly TeamBotLine[]): void {
    const adding = saved
      .then(() => this.add(lines))
      .catch((error: unknown) => {
        console.warn('[bots] a change the team’s audit log is not told of was not saved', error)
      })
      .finally(() => this.unsaved.delete(adding))
    this.unsaved.add(adding)
  }

  /** Sends what waits for the account signed in now, until a try fails; also called as one signs in and
   *  Orca starts. */
  send(): Promise<void> {
    this.stopped = false
    if (!this.sending) {
      this.endRetry()
      this.sending = this.sendAll()
        .catch((error: unknown) => {
          console.warn('[bots] could not tell the team’s audit log of a change', error)
          this.sendLater()
        })
        .finally(() => {
          this.sending = null
        })
    }
    return this.sending
  }

  /** For quit: what waits is on the disk. */
  async settled(): Promise<void> {
    await Promise.all(this.unsaved)
    // What came before the file was read is saved once it is.
    await this.loading?.catch(() => undefined)
    await this.writer.settled()
  }

  stop(): void {
    this.stopped = true
    this.endRetry()
  }

  private endRetry(): void {
    clearTimeout(this.retry)
    this.retry = undefined
  }

  private sendLater(
    failure: Pick<ConnectorFailure, 'retryAfterMs'> = { retryAfterMs: null }
  ): void {
    if (!this.stopped) {
      const wait = connectorRetryDelayMs(this.failures++, failure, Math.random, RETRY_MAX_MS)
      this.retry = setTimeout(() => void this.send(), wait)
      this.retry.unref?.()
    }
  }

  private async sendAll(): Promise<void> {
    while (this.deps.on() && !this.stopped) {
      await (this.loading ??= this.load())
      // Turned off while the file was read.
      if (!this.deps.on() || this.stopped) {
        return
      }
      this.keep(this.lines)
      const cloud = this.deps.cloud()
      const account = cloud?.signedInAccount()
      const first = this.lines.find((line) => line.account === account)
      if (!cloud || !first) {
        return
      }
      const batch = this.alone.has(first.event.id)
        ? [first]
        : this.lines.filter((line) => batchKey(line) === batchKey(first)).slice(0, BATCH)
      const body = { orgId: first.orgId, bot: first.bot, events: batch.map(({ event }) => event) }
      const done = new Set(batch.map(({ event }) => event.id))
      this.onTheWay = done
      const sent = await cloud.call(PATH, body, z.undefined()).finally(() => {
        this.onTheWay = new Set()
      })
      if (!sent.ok && !refusedForGood(sent)) {
        this.sendLater(sent)
        return
      }
      this.failures = 0
      const unread = !sent.ok && sent.status === 400
      if (unread && batch.length > 1) {
        this.alone = done
        continue
      }
      const rest = this.lines.filter(({ event }) => !done.has(event.id))
      this.keep(unread && !saysLost(first) ? [...rest, lostLine(first, 1, Date.now())] : rest)
    }
  }

  private keep(asked: readonly TeamBotLine[]): void {
    const before = this.lines
    const isOnTheWay = ({ event }: TeamBotLine) => this.onTheWay.has(event.id)
    const held = asked.filter(isOnTheWay)
    const others = held.length > 0 ? asked.filter((line) => !isOnTheWay(line)) : asked
    const limited = withinLimits(others, Date.now(), MAX_LINES - held.length)
    const lines = [...held, ...limited]
    this.lines = lines
    // Before the file is read, a save would drop what it holds.
    if (
      this.loaded &&
      (lines.length !== before.length || lines.some((line, at) => line !== before[at]))
    ) {
      this.writer.save(lines)
    }
  }

  private async load(): Promise<void> {
    let saved: TeamBotLine[]
    try {
      saved = await this.read()
    } catch (error) {
      // Read again later: a save now would drop what it holds.
      this.loading = null
      throw error
    }
    if (!this.deps.on()) {
      // Turned off meanwhile, when nothing is written: read again once it is on.
      this.loading = null
      return
    }
    this.loaded = true
    const added = this.lines
    // So that it is written back as it was read: a line made for an unreadable one keeps its id.
    this.lines = []
    this.keep([...saved, ...added])
  }

  private async read(): Promise<TeamBotLine[]> {
    const text = await readFile(this.file(), 'utf8').catch((error: unknown) => {
      if (isFileMissing(error)) {
        return null
      }
      throw error
    })
    try {
      const now = Date.now()
      return text === null
        ? []
        : LinesFile.parse(JSON.parse(text)).lines.flatMap((line) => readableLine(line, now))
    } catch (error) {
      console.warn('[bots] could not read what the team’s audit log is still to be told', error)
      return []
    }
  }

  private file(): string {
    this.path ??= this.deps.file()
    return this.path
  }
}
