// Keeping the coordinator's copies current: each answered roster read of a fleet host also reads its
// bots' looks, automations and recent runs (with the host's existing methods) and saves them.
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { isWorkerFleetOn } from '../../runtime/orchestration/federation/worker-fleet-switch'
import { subscribeFleetEvents } from '../../runtime/orchestration/fleet-dashboard/fleet-event-bus'
import type { FleetEventKind } from '#shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { BOT_NAME_MAX_LENGTH, BotNameSchema } from '#shared/bots/core/bot-record-schemas'
import {
  HOST_BOT_COPY_RUNS_KEPT,
  HOST_BOT_COPY_SPECIALTY_MAX,
  hostBotCopyLine,
  HOST_BOT_COPY_SUMMARY_MAX,
  type HostBotCopyAutomation,
  type HostBotCopyRun
} from '#shared/bots/host-bot-copy'
import {
  pairedBotRosterCache,
  readPairedBotRosters,
  type CachedPairedBotRoster,
  type PairedBotRosterCache,
  type PairedBotServers
} from '../hosts/paired-bot-rosters'
import { saveHostBotRead, type HostBotRead } from './host-bot-copy-store'

const READ_TIMEOUT_MS = 8_000
/** A host answered this recently is not read again for its copy. */
const REFRESH_AFTER_MS = 10 * 60_000
const FIRST_SWEEP_MS = 2 * 60_000
/** Runs asked of a host per read, across all its bots. */
const RUNS_READ = 100
const AUTOMATION_LINE_MAX = 200
const AUTOMATION_PROMPT_MAX = 500

export type HostBotCopyRuntime = {
  parts: {
    orchestration: Pick<
      OrcaRuntimeService['parts']['orchestration'],
      'getOrchestrationDb' | 'callOrchestrationWorkerServer' | 'listOrchestrationWorkerServers'
    >
    host: { requireStore?: OrcaRuntimeService['parts']['host']['requireStore'] }
  }
} & {
  pairedBotRosters: Pick<OrcaRuntimeService['pairedBotRosters'], 'remember'>
}

const BotLooks = lazyZodSchema(() =>
  z.object({
    bots: z.array(
      z
        .object({
          id: z.string(),
          avatar: z.string().nullable().optional(),
          avatarColor: z.string().nullable().optional()
        })
        .passthrough()
    )
  })
)

const Automations = lazyZodSchema(() =>
  z.object({
    automations: z.array(
      z
        .object({
          id: z.string(),
          name: z.string(),
          prompt: z.string().catch(''),
          enabled: z.boolean().catch(false),
          rrule: z.string().nullable().optional(),
          timezone: z.string().nullable().optional(),
          on: z.array(z.unknown()).optional(),
          bot: z.object({ botId: z.string() }).passthrough().optional()
        })
        .passthrough()
    )
  })
)

const Runs = lazyZodSchema(() =>
  z.object({
    runs: z.array(
      z
        .object({
          id: z.string(),
          automationId: z.string(),
          title: z.string().catch(''),
          status: z.string(),
          scheduledFor: z.number().optional(),
          createdAt: z.number().optional(),
          outputSnapshot: z.object({ content: z.string() }).passthrough().nullable().optional(),
          error: z.string().nullable().optional()
        })
        .passthrough()
    )
  })
)

async function ask<T>(
  runtime: HostBotCopyRuntime,
  environmentId: string,
  method: string,
  params: unknown,
  schema: z.ZodType<T>
): Promise<T | null> {
  try {
    const parsed = schema.safeParse(
      await runtime.parts.orchestration.callOrchestrationWorkerServer(
        environmentId,
        method,
        params,
        READ_TIMEOUT_MS
      )
    )
    return parsed.success ? parsed.data : null
  } catch {
    // An older host without the method, or one that stopped answering: the roster fields stay.
    return null
  }
}

function clip(text: string | null | undefined): string | null {
  const trimmed = text?.trim()
  if (!trimmed) {
    return null
  }
  return trimmed.length > HOST_BOT_COPY_SUMMARY_MAX
    ? `${trimmed.slice(0, HOST_BOT_COPY_SUMMARY_MAX - 1)}…`
    : trimmed
}

/** One host's bots as its roster, `bots.list`, `automation.list` and `automation.runs` answer now. */
export async function readHostBots(
  runtime: HostBotCopyRuntime,
  roster: CachedPairedBotRoster
): Promise<HostBotRead> {
  const { environmentId } = roster
  const [looks, automations, runs] = await Promise.all([
    ask(runtime, environmentId, 'bots.list', undefined, BotLooks),
    ask(runtime, environmentId, 'automation.list', {}, Automations),
    ask(runtime, environmentId, 'automation.runs', { preview: true, limit: RUNS_READ }, Runs)
  ])
  const complete = automations !== null && runs !== null
  return {
    environmentId,
    hostName: roster.server.name,
    // Host text is only kept cleaned: a revive seeds it into SOUL.md and a first turn.
    bots: roster.bots.flatMap((bot) => {
      const name = BotNameSchema.safeParse(hostBotCopyLine(bot.name, BOT_NAME_MAX_LENGTH))
      if (!name.success) {
        return []
      }
      const look = looks?.bots.find((entry) => entry.id === bot.id)
      const own = (automations?.automations ?? []).filter(
        (automation) => automation.bot?.botId === bot.id
      )
      const ownIds = new Set(own.map((automation) => automation.id))
      const botRuns: HostBotCopyRun[] | null = runs
        ? runs.runs
            .filter((run) => ownIds.has(run.automationId))
            .map((run) => ({
              id: run.id,
              automationId: run.automationId,
              title: hostBotCopyLine(run.title, AUTOMATION_LINE_MAX),
              status: run.status,
              at: run.scheduledFor ?? run.createdAt ?? 0,
              summary: clip(run.outputSnapshot?.content),
              error: clip(run.error)
            }))
            .slice(0, HOST_BOT_COPY_RUNS_KEPT)
        : null
      return [
        {
          botId: bot.id,
          complete,
          runs: botRuns,
          definition: {
            name: name.data,
            agent: bot.agent,
            specialty: hostBotCopyLine(bot.specialty, HOST_BOT_COPY_SPECIALTY_MAX) || null,
            paused: bot.paused,
            avatar: look?.avatar ?? null,
            avatarColor: look?.avatarColor ?? null,
            automations: own.map((automation): HostBotCopyAutomation => ({
              id: automation.id,
              name: hostBotCopyLine(automation.name, AUTOMATION_LINE_MAX),
              prompt: hostBotCopyLine(automation.prompt, AUTOMATION_PROMPT_MAX),
              enabled: automation.enabled,
              rrule: automation.on?.length ? null : (automation.rrule ?? null),
              timezone: automation.timezone ?? null
            }))
          }
        }
      ]
    })
  }
}

type KeeperState = { readAt: Map<string, number>; reading: Set<string> }
const states = new WeakMap<HostBotCopyRuntime, KeeperState>()

function stateOf(runtime: HostBotCopyRuntime): KeeperState {
  let state = states.get(runtime)
  if (!state) {
    state = { readAt: new Map(), reading: new Set() }
    states.set(runtime, state)
  }
  return state
}

/** A roster a fleet host just answered: its copy is brought up to date, at most every few minutes. */
export function keepHostBotCopy(runtime: HostBotCopyRuntime, roster: CachedPairedBotRoster): void {
  if (!isWorkerFleetOn(runtime)) {
    return
  }
  const state = stateOf(runtime)
  const last = state.readAt.get(roster.environmentId) ?? 0
  if (state.reading.has(roster.environmentId) || Date.now() - last < REFRESH_AFTER_MS) {
    return
  }
  state.reading.add(roster.environmentId)
  void readHostBots(runtime, roster)
    .then((read) => {
      saveHostBotRead(runtime.parts.orchestration.getOrchestrationDb(), read)
      state.readAt.set(roster.environmentId, Date.now())
    })
    .catch((error: unknown) => console.warn('[bots] keeping a host bot copy failed', error))
    .finally(() => state.reading.delete(roster.environmentId))
}

const armed = new WeakSet<HostBotCopyRuntime>()

/** Fleet events that say a host answers now: its copy is brought up to date while it can be read. */
const HOST_ANSWERS: ReadonlySet<FleetEventKind> = new Set([
  'host_live',
  'host_woke',
  'host_restarted',
  'host_suspect',
  'host_drain_started',
  'pool_member_created',
  'pool_member_resumed',
  'worker_moved',
  'worker_resumed',
  'commits_shared',
  'files_sent'
])

/** Reads every paired host's roster once after start, then a host's whenever the fleet says it
 *  answers, so its copy is current when it goes away even if nothing asked for its bots. */
export function armHostBotCopySweep(runtime: HostBotCopyRuntime): void {
  if (armed.has(runtime)) {
    return
  }
  armed.add(runtime)
  const sweep = (only?: ReadonlySet<string>): void => {
    if (!isWorkerFleetOn(runtime)) {
      return
    }
    void readPairedBotRosters(runtime.parts.orchestration, only)
      .then((rosters) => runtime.pairedBotRosters.remember(rosters, { complete: !only }))
      .catch((error: unknown) => console.warn('[bots] host bot copy sweep failed', error))
  }
  setTimeout(() => sweep(), FIRST_SWEEP_MS).unref?.()
  subscribeFleetEvents((event) => {
    const environmentId = event.environmentId
    if (!environmentId || !HOST_ANSWERS.has(event.kind)) {
      return
    }
    const state = stateOf(runtime)
    const last = state.readAt.get(environmentId) ?? 0
    if (!state.reading.has(environmentId) && Date.now() - last >= REFRESH_AFTER_MS) {
      sweep(new Set([environmentId]))
    }
  })
}

/** The paired servers' roster cache, keeping this coordinator's copy of each server's bots. */
export function pairedBotRosterCacheKeepingCopies(
  servers: PairedBotServers,
  runtime: HostBotCopyRuntime
): PairedBotRosterCache {
  return pairedBotRosterCache(servers, (roster) => keepHostBotCopy(runtime, roster))
}
