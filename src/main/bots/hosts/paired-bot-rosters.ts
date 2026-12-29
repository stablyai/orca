// The bots on this host's paired servers, as `bot list` and an `@` pick of one read them: each
// server's own roster, read from it, with the `--on` that reaches it.
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  BOT_SPECIALTY_MAX_LENGTH,
  PLAIN_BOT_ID_PATTERN,
  type BotRosterEntry,
  type BotRosterServer
} from '../../../shared/bot-roster'
import { BOT_AGENTS } from '../../../shared/bot-types'
import type { PairedServerBotsAnswer } from '../../../shared/bots/paired-server-bots'
import { withTimeoutResult } from '../../../shared/concurrency/promise-timeout-fallback'
import type { RuntimeOrchestrationEnvelope } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { stripAnsiEscapeSequences } from '#shared/terminal/protocol/escape/ansi-escape-sequences'
import { isSafeDisplayText, toSafeDisplayLine } from '#shared/text/display-text-safety'
import type { OrchestrationEnvironmentCallOptions } from '../../runtime/orchestration/federation/environment-transport'

const ROSTER_READ_TIMEOUT_MS = 4_000
// Keeps parsing a broken or hostile reply short; far above any real roster, as the excess is dropped.
const PAIRED_ROSTER_MAX_BOTS = 1_000
const PAIRED_ROSTER_NAME_MAX_LENGTH = 200
const PAIRED_ROSTER_MAX_LINKED = 64
const PAIRED_ROSTER_LINKED_MAX_LENGTH = 120

function cleanRosterText(raw: string, maxChars: number): string {
  const cleaned = toSafeDisplayLine(stripAnsiEscapeSequences(raw))
  const chars = Array.from(cleaned)
  return chars.length <= maxChars ? cleaned : chars.slice(0, maxChars).join('').trimEnd()
}

const PairedRosterEntry = lazyZodSchema(() =>
  z.object({
    id: z.string().regex(PLAIN_BOT_ID_PATTERN),
    name: z.string().min(1).max(PAIRED_ROSTER_NAME_MAX_LENGTH),
    agent: z.enum(BOT_AGENTS),
    paused: z.boolean(),
    specialty: z
      .string()
      .nullable()
      .transform((value) =>
        value === null ? null : cleanRosterText(value, BOT_SPECIALTY_MAX_LENGTH) || null
      ),
    linked: z.array(z.string()).transform((items) =>
      items
        .slice(0, PAIRED_ROSTER_MAX_LINKED)
        .map((place) => cleanRosterText(place, PAIRED_ROSTER_LINKED_MAX_LENGTH))
        .filter(Boolean)
    )
  })
)

const PairedRoster = lazyZodSchema(() => z.object({ bots: z.array(z.unknown()) }))

const PairedStatus = lazyZodSchema(() => z.object({ runtimeId: z.string().min(1) }))

export type PairedBotServers = {
  listOrchestrationWorkerServers(): Promise<readonly { environmentId: string; name: string }[]>
  callOrchestrationWorkerServer(
    selector: string,
    method: string,
    params: unknown,
    timeoutMs?: number,
    envelope?: RuntimeOrchestrationEnvelope,
    internal?: Pick<OrchestrationEnvironmentCallOptions, 'signal'>
  ): Promise<unknown>
}

export type PairedBotRoster =
  | { environmentId: string; server: BotRosterServer; bots: BotRosterEntry[] }
  | { environmentId: string; server: BotRosterServer; unreachable: true }

/** Each paired server's bots, read in parallel; `only` limits the read to those server ids. A server
 *  that can't be read now says so in place of its bots. */
export async function readPairedBotRosters(
  orchestration: PairedBotServers,
  only?: ReadonlySet<string>
): Promise<PairedBotRoster[]> {
  const servers = await orchestration.listOrchestrationWorkerServers().catch(() => [])
  const read = servers.filter((server) => !only || only.has(server.environmentId))
  return await Promise.all(
    read.map(async ({ environmentId, name }): Promise<PairedBotRoster> => {
      const server = pairedRosterServer(servers, environmentId, name)
      const controller = new AbortController()
      try {
        // Asked without allComputers, so the server lists only its own bots and asks no one else,
        // and without chats, which this list drops. The deadline also covers the queue and the
        // connection setup before the send, so an offline server can't hold up the list.
        const answered = await withTimeoutResult(
          orchestration.callOrchestrationWorkerServer(
            environmentId,
            'bots.roster',
            { withoutChats: true },
            ROSTER_READ_TIMEOUT_MS,
            undefined,
            { signal: controller.signal }
          ),
          ROSTER_READ_TIMEOUT_MS
        )
        if (!answered.ok) {
          controller.abort()
          return { environmentId, server, unreachable: true }
        }
        const answer = PairedRoster.parse(answered.value)
        const bots = answer.bots.slice(0, PAIRED_ROSTER_MAX_BOTS).flatMap((value) => {
          const entry = PairedRosterEntry.safeParse(value)
          return entry.success ? [{ ...entry.data, server }] : []
        })
        return { environmentId, server, bots }
      } catch {
        return { environmentId, server, unreachable: true }
      }
    })
  )
}

/**
 * This host's paired servers and their bots, for a client that reaches only this host. One hop:
 * each server is asked only for its own bots, so a circular pairing never fans out again, and one
 * whose process is this host's own (a pairing back to itself) is left out.
 */
export async function readPairedServerBots(
  orchestration: PairedBotServers,
  ownRuntimeId: string
): Promise<{ answer: PairedServerBotsAnswer; rosters: PairedBotRoster[] }> {
  const [rosters, runtimeIds] = await Promise.all([
    readPairedBotRosters(orchestration),
    orchestration
      .listOrchestrationWorkerServers()
      .catch(() => [])
      .then((servers) =>
        Promise.all(
          servers.map(async ({ environmentId }) => {
            const status = await orchestration
              .callOrchestrationWorkerServer(
                environmentId,
                'status.get',
                undefined,
                ROSTER_READ_TIMEOUT_MS
              )
              .catch(() => null)
            const parsed = PairedStatus.safeParse(status)
            return [environmentId, parsed.success ? parsed.data.runtimeId : null] as const
          })
        )
      )
      .then((entries) => new Map(entries))
  ])
  const servers = rosters.flatMap((roster) => {
    const runtimeId = runtimeIds.get(roster.environmentId) ?? null
    return runtimeId === ownRuntimeId
      ? []
      : [
          {
            environmentId: roster.environmentId,
            name: roster.server.name,
            runtimeId,
            bots: 'bots' in roster ? roster.bots : null
          }
        ]
  })
  return { answer: { runtimeId: ownRuntimeId, servers }, rosters }
}

/** A paired server's bots as last read; null before any read of it answered. */
export type KnownPairedBotRoster = {
  environmentId: string
  server: BotRosterServer
  bots: readonly BotRosterEntry[] | null
}

/** A paired server's roster as one read answered it, under its current name and `--on`. */
export type CachedPairedBotRoster = {
  environmentId: string
  server: BotRosterServer
  bots: readonly BotRosterEntry[]
}

export type PairedBotRosterCache = {
  /** The asked servers as last read, refreshing them in the background for the next ask. */
  read(servers: ReadonlySet<string>): Promise<KnownPairedBotRoster[]>
  /** Each server any read answered, without listing servers or touching the network. */
  lastRead(): readonly CachedPairedBotRoster[]
  /** Keeps what a read just answered, so the next ask needn't wait on it. `complete`: the read
   *  covered every paired server, so one it didn't list is no longer paired. */
  remember(rosters: readonly PairedBotRoster[], options?: { complete?: boolean }): void
}

/** The paired servers' bots without waiting on the network: what each was last read to hold, while
 *  a read in the background brings it up to date for the next ask. A server that can't be read keeps
 *  its last answer, under the name and `--on` it has now. */
export function pairedBotRosterCache(orchestration: PairedBotServers): PairedBotRosterCache {
  const known = new Map<string, CachedPairedBotRoster>()
  const reading = new Set<string>()
  const remember: PairedBotRosterCache['remember'] = (rosters, options) => {
    // An empty list may be a failed server listing, so it keeps what is known.
    if (options?.complete && rosters.length > 0) {
      const listed = new Set(rosters.map((roster) => roster.environmentId))
      for (const id of known.keys()) {
        if (!listed.has(id)) {
          known.delete(id)
        }
      }
    }
    for (const roster of rosters) {
      const bots = 'bots' in roster ? roster.bots : known.get(roster.environmentId)?.bots
      if (bots) {
        known.set(roster.environmentId, {
          environmentId: roster.environmentId,
          server: roster.server,
          bots
        })
      }
    }
  }
  const refresh = (ids: readonly string[]): void => {
    const stale = ids.filter((id) => !reading.has(id))
    if (stale.length === 0) {
      return
    }
    stale.forEach((id) => reading.add(id))
    void readPairedBotRosters(orchestration, new Set(stale))
      .then((rosters) => remember(rosters))
      .catch(() => {})
      .finally(() => stale.forEach((id) => reading.delete(id)))
  }
  return {
    read: async (servers) => {
      const all = await orchestration.listOrchestrationWorkerServers().catch(() => [])
      const asked = all.filter((server) => servers.has(server.environmentId))
      refresh(asked.map((server) => server.environmentId))
      return asked.map(({ environmentId, name }) => ({
        environmentId,
        server: pairedRosterServer(all, environmentId, name),
        bots: known.get(environmentId)?.bots ?? null
      }))
    },
    lastRead: () => [...known.values()],
    remember
  }
}

/** This host's roster, then each paired server's bots, and the servers that couldn't be read. */
export function withPairedBotRosters(
  own: BotRosterEntry[],
  servers: readonly PairedBotRoster[]
): { bots: BotRosterEntry[]; unreachable: { name: string }[] } {
  return {
    bots: [...own, ...servers.flatMap((server) => ('bots' in server ? server.bots : []))],
    unreachable: servers.flatMap((server) =>
      'unreachable' in server ? [{ name: server.server.name }] : []
    )
  }
}

function pairedRosterServer(
  servers: readonly { environmentId: string; name: string }[],
  environmentId: string,
  name: string
): BotRosterServer {
  return {
    name: cleanRosterText(name, PAIRED_ROSTER_NAME_MAX_LENGTH) || environmentId,
    on: serverSelector(servers, environmentId, name)
  }
}

// A name reads better than an id, but only one no other paired server shares, and one a command and
// its code span can hold as typed across POSIX sh and PowerShell.
function serverSelector(
  servers: readonly { environmentId: string; name: string }[],
  environmentId: string,
  name: string
): string {
  const shared = servers.some(
    (other) => other.environmentId !== environmentId && other.name === name
  )
  return shared ||
    !isSafeDisplayText(name) ||
    !/^[^`'\\<>\u2018-\u201B\p{Cc}\p{Zl}\p{Zp}]+$/u.test(name) ||
    name.trim() !== name
    ? environmentId
    : name
}
