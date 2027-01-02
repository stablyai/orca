// Tells a team's audit log who got or lost a bot shared with the team. A line waits in an owner-only file,
// over restarts, until the server has it. The change it tells of never waits for it.
import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { isFileMissing } from '#shared/errors/errno-code'
import { connectorRetryDelayMs } from '../../connector-cloud/connector-outbox'
import type {
  ConnectorFailure,
  ConnectorResult
} from '../../connector-cloud/connector-cloud-request'
import { CoalescingFileWriter } from '../../filesystem/coalescing-file-writer'
import { writeOwnerOnlyFileDurable } from '../../filesystem/owner-only-durable-file-write'
import { teamBotEvent, TeamBotEventSchema } from './team-bot-changes'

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
    bot: z.object({ id: z.string(), name: z.string() }),
    event: TeamBotEventSchema
  })
)
type TeamBotLine = z.infer<typeof TeamBotLineSchema>

// Read line by line, so one a newer Orca wrote is dropped, never the whole list.
const LinesFile = lazyZodSchema(() =>
  z.object({
    v: z.literal(1),
    lines: z
      .array(z.unknown())
      .transform((lines) => lines.flatMap((line) => TeamBotLineSchema.safeParse(line).data ?? []))
  })
)

const botKey = ({ account, orgId, bot }: TeamBotLine): string =>
  JSON.stringify([account, orgId, bot.id, bot.name])

/** The lines still worth sending, and for each bot one that says how many were given up. */
function withoutGivenUp(lines: readonly TeamBotLine[], now: number): TeamBotLine[] {
  const fresh = lines.filter(({ event }) => now - event.at <= MAX_AGE_MS)
  const kept = new Set(fresh.slice(-MAX_LINES))
  if (kept.size === lines.length) {
    return [...lines]
  }
  const saysLost = (line: TeamBotLine) => line.event.action === 'entries_lost'
  const lost = new Map<string, TeamBotLine>()
  for (const line of lines.filter((entry) => !kept.has(entry) || saysLost(entry))) {
    const before = lost.get(botKey(line))?.event.count ?? 0
    const count = before + (saysLost(line) ? (line.event.count ?? 1) : 1)
    const event = teamBotEvent({ action: 'entries_lost', count }, now)
    lost.set(botKey(line), { ...line, event })
  }
  return [...[...kept].filter((line) => !saysLost(line)), ...lost.values()]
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
      this.keep([...this.lines, ...lines])
      void this.send()
    }
  }

  /** Sends what waits for the account signed in now, until a try fails; also called as one signs in and
   *  Orca starts. */
  send(): Promise<void> {
    if (!this.sending) {
      clearTimeout(this.retry)
      this.sending = this.sendAll()
        .catch((error: unknown) => {
          console.warn('[bots] could not tell the team’s audit log of a change', error)
        })
        .finally(() => {
          this.sending = null
        })
    }
    return this.sending
  }

  /** For quit: what waits is on the disk. */
  settled(): Promise<void> {
    return this.writer.settled()
  }

  stop(): void {
    clearTimeout(this.retry)
  }

  private async sendAll(): Promise<void> {
    await (this.loading ??= this.load())
    while (this.deps.on()) {
      this.keep(withoutGivenUp(this.lines, Date.now()))
      const cloud = this.deps.cloud()
      const account = cloud?.signedInAccount()
      const first = this.lines.find((line) => line.account === account)
      if (!cloud || !first) {
        return
      }
      const batch = this.lines.filter((line) => botKey(line) === botKey(first)).slice(0, BATCH)
      const body = { orgId: first.orgId, bot: first.bot, events: batch.map(({ event }) => event) }
      const sent = await cloud.call(PATH, body, z.undefined())
      if (!sent.ok && !refusedForGood(sent)) {
        this.retry = setTimeout(
          () => void this.send(),
          connectorRetryDelayMs(this.failures++, sent, Math.random, RETRY_MAX_MS)
        )
        this.retry.unref?.()
        return
      }
      this.failures = 0
      const done = new Set(batch.map(({ event }) => event.id))
      this.keep(this.lines.filter(({ event }) => !done.has(event.id)))
    }
  }

  private keep(lines: readonly TeamBotLine[]): void {
    const before = this.lines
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
    const saved = await this.read()
    this.loaded = true
    const added = this.lines
    this.lines = saved
    this.keep([...saved, ...added])
  }

  private async read(): Promise<TeamBotLine[]> {
    try {
      return LinesFile.parse(JSON.parse(await readFile(this.file(), 'utf8'))).lines
    } catch (error) {
      if (!isFileMissing(error)) {
        console.warn('[bots] could not read what the team’s audit log is still to be told', error)
      }
      return []
    }
  }

  private file(): string {
    this.path ??= this.deps.file()
    return this.path
  }
}
