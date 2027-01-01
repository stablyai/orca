/** Stop terminals by handle, then managed-decommission orcad/daemon. Claim stopped only with zero-session census, exact serving-orcad identity and retired daemon evidence. */
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { errorMessage } from '#shared/errors/error-message'
import type { OrcadDecommissionResult } from '#shared/remote-runtime/orcad-lifecycle/orcad-decommission'
import { ORCAD_MANAGED_REMOTE_PORT } from '#shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import {
  countOrcadTerminals,
  isAnsweredOrcadTerminalCensus,
  type OrcadTerminalCensus
} from '#shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import type { RuntimeTerminalListResult } from '#shared/terminal/runtime/runtime-terminal-contracts'
import { wslHostServerStopReason } from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import type { WslHostServerStop } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { OrcadHostTransport } from '../../../managed-server/install/orcad-host-transport'
import { readRemoteOrcadManagedStopTarget } from '../../../managed-server/lifecycle/orcad-managed-remote-stop'
import { managedOrcadSlot } from '../../../managed-server/lifecycle/orcad-managed-runtime-context'
import { resolveOrcadRemoteContext } from '../../../managed-server/install/orcad-remote-context'
import { decommissionRemoteOrcad } from '../../../managed-server/install/orcad-remote-decommission'
import type { WslOrcadHostTarget } from '../../orcad/wsl-orcad-host-target'
import { readWslHostPeerDesktops, type WslHostPeerDesktops } from './wsl-host-peer-desktops'

const CENSUS_ATTEMPTS = 20
const CENSUS_INTERVAL_MS = 250
/** Each may take 5 s when the terminal daemon hangs, which is when a user removes a host. */
const REMOVE_NULL_COUNTS_IN_A_ROW = 3

/** A terminal Orca asked to close but that may still run, named so the user can find it. */
export type WslHostTerminalLeftover = { handle: string; worktreeId: string; reason: string }

type WslHostServerStopSteps = {
  /** Which other desktops share this server; throws when it can't say. */
  peerDesktops: () => Promise<WslHostPeerDesktops>
  /** Closes every terminal orcad runs; returns the ones that refused instead of stopping. */
  endTerminals: () => Promise<WslHostTerminalLeftover[]>
  census: () => Promise<OrcadTerminalCensus>
  /** The runtime id of the orcad the bridge is serving; read before the bridge closes. */
  servingRuntimeId: () => Promise<string | null>
  /** After the bridge closed: liveness must not see this exit as a crash to recover. */
  closeBridge: () => Promise<void>
  decommission: (
    census: OrcadTerminalCensus,
    servingRuntimeId: string | null
  ) => Promise<OrcadDecommissionResult>
  sleep?: (ms: number) => Promise<void>
  /** A census that already waits on its own needs no retries; default 20, 250 ms apart. */
  censusAttempts?: number
  /** Before any terminal ends, refuse a stop the decommission would refuse too, in this action's words. */
  refuseFirstFor?: 'restart' | 'remove'
}

async function settledCensus(
  steps: WslHostServerStopSteps,
  settled: (census: OrcadTerminalCensus) => boolean
): Promise<OrcadTerminalCensus> {
  const sleep = steps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  let census = await steps.census()
  const attempts = steps.censusAttempts ?? CENSUS_ATTEMPTS
  for (let attempt = 1; attempt < attempts && !settled(census); attempt += 1) {
    await sleep(CENSUS_INTERVAL_MS)
    census = await steps.census()
  }
  return census
}

/** A kept chat stays with the terminal daemon, so the server can't stop until that chat ends. */
async function refusalBeforeEnding(
  steps: WslHostServerStopSteps
): Promise<Extract<WslHostServerStop, { stopped: false }> | null> {
  if (!steps.refuseFirstFor) {
    return null
  }
  const restarting = steps.refuseFirstFor === 'restart'
  let chatsSeen = 0
  let nullsInARow = 0
  // A chat closed just now takes a moment to leave the count.
  const census = await settledCensus(steps, (read) => {
    if (read.liveSessions === null) {
      nullsInARow += 1
      return (
        !restarting &&
        (!isAnsweredOrcadTerminalCensus(read) || nullsInARow >= REMOVE_NULL_COUNTS_IN_A_ROW)
      )
    }
    nullsInARow = 0
    chatsSeen = read.liveRelays ?? 0
    return chatsSeen === 0
  })
  const uncounted = census.liveSessions === null
  if (uncounted && restarting) {
    return {
      stopped: false,
      verdict: 'unverifiable',
      ...wslHostServerStopReason('restartCountUnanswered')
    }
  }
  // Only a count clears a chat seen before; a missing one doesn't.
  const count = uncounted ? chatsSeen : (census.liveRelays ?? 0)
  const code = restarting ? 'restartChatsRunning' : 'removeChatsRunning'
  return count > 0
    ? { stopped: false, verdict: 'live', ...wslHostServerStopReason(code, { count }) }
    : null
}

function describeLeftovers(leftovers: readonly WslHostTerminalLeftover[]): string {
  return leftovers
    .map((leftover) => `${leftover.handle} (${leftover.worktreeId}): ${leftover.reason}`)
    .join('; ')
}

export async function stopWslHostServer(steps: WslHostServerStopSteps): Promise<WslHostServerStop> {
  const problems: string[] = []
  // Anything proven still running makes the stop `live`; only doubt leaves it `unverifiable`.
  let provenLive = false
  // Another Orca using this server keeps it: only this desktop lets go.
  let peers: WslHostPeerDesktops
  try {
    peers = await steps.peerDesktops()
  } catch (error) {
    await steps.closeBridge()
    return {
      stopped: false,
      verdict: 'unverifiable',
      ...wslHostServerStopReason('peerCheckFailed', { detail: errorMessage(error) })
    }
  }
  if (peers.kind === 'shared') {
    await steps.closeBridge()
    return { stopped: true, keptForOtherDesktops: peers.names }
  }
  if (peers.kind === 'unsupported') {
    console.warn(
      '[wsl-hosts] This WSL host’s server predates the shared-host check; removing it ends its terminals for every Orca using it.'
    )
  }
  const refusal = await refusalBeforeEnding(steps)
  if (refusal) {
    return refusal
  }
  let leftovers: WslHostTerminalLeftover[] = []
  try {
    leftovers = await steps.endTerminals()
  } catch (error) {
    problems.push(`Orca couldn’t list the host’s terminals: ${errorMessage(error)}`)
  }
  // PTY close is not shell-exit proof; wait for zero-session census.
  const census = await settledCensus(steps, ({ liveSessions }) => liveSessions === 0)
  const terminals = countOrcadTerminals(census)
  const servingRuntimeId = await steps.servingRuntimeId().catch(() => null)
  await steps.closeBridge()
  if (leftovers.length > 0) {
    provenLive = true
    problems.push(`Terminals that refused to close: ${describeLeftovers(leftovers)}`)
  }
  if (census.liveSessions !== null && census.liveSessions > 0) {
    provenLive = true
  }
  // The decommission's own reason counts the chats.
  if (terminals !== 0) {
    problems.push(
      terminals === null
        ? 'The terminal daemon did not answer a session count.'
        : `${terminals} terminal session${terminals === 1 ? '' : 's'} kept running.`
    )
  }
  // Decommission still verifies/refuses live sessions; retain its evidence.
  const result = await steps.decommission(census, servingRuntimeId)
  if (result.outcome === 'refused') {
    provenLive ||= result.verdict === 'live'
    problems.push(`Orca’s server kept running: ${result.reason}`)
  } else if (result.retirement !== 'retired') {
    provenLive ||= result.retirement === 'live'
    problems.push('Orca’s server stopped, but its terminal daemon is still running.')
  }
  return problems.length === 0
    ? { stopped: true }
    : {
        stopped: false,
        reason: problems.join(' '),
        verdict: provenLive ? 'live' : 'unverifiable'
      }
}

/** Use saved environment pairing and routed RPC for removal, never the bridge's raw pairing offer. */
export type WslHostRuntimeAccess = {
  isReady?: (environmentId: string) => boolean | Promise<boolean>
  call: (environmentId: string, method: string, params: unknown) => Promise<unknown>
  census: (environmentId: string) => Promise<OrcadTerminalCensus>
}

// Only what removal reads from each live terminal.
const TerminalHandlesSchema = lazyZodSchema(
  () =>
    z.object({
      terminals: z.array(z.object({ handle: z.string().min(1), worktreeId: z.string() }))
    }) satisfies z.ZodType<{
      terminals: Pick<RuntimeTerminalListResult['terminals'][number], 'handle' | 'worktreeId'>[]
    }>
)

const RuntimeIdSchema = lazyZodSchema(() => z.object({ runtimeId: z.string().min(1) }))

/** Closing terminals, counting what is left and naming the serving orcad, all through its RPC. */
export function wslHostRuntimeStopSteps(
  access: WslHostRuntimeAccess,
  environmentId: string
): Pick<WslHostServerStopSteps, 'peerDesktops' | 'endTerminals' | 'census' | 'servingRuntimeId'> {
  return {
    peerDesktops: () =>
      readWslHostPeerDesktops((method, params) => access.call(environmentId, method, params)),
    endTerminals: async () => {
      const list = TerminalHandlesSchema.parse(
        await access.call(environmentId, 'terminal.list', { limit: 1000, includePreview: false })
      )
      const leftovers: WslHostTerminalLeftover[] = []
      // Close by handle so deleted-project terminals remain addressable; one refusal must not skip other terminals/server stop.
      for (const terminal of list.terminals) {
        try {
          await access.call(environmentId, 'terminal.close', { terminal: terminal.handle })
        } catch (error) {
          leftovers.push({ ...terminal, reason: errorMessage(error) })
        }
      }
      return leftovers
    },
    census: () => access.census(environmentId),
    servingRuntimeId: async () =>
      RuntimeIdSchema.parse(await access.call(environmentId, 'status.get', undefined)).runtimeId
  }
}

/** After bridge close, decommission via wsl.exe only if recorded active orcad matches the previously serving runtime; re-add may have adopted another instance. */
export function decommissionWslHostOrcad(
  target: WslOrcadHostTarget,
  transport: OrcadHostTransport
): WslHostServerStopSteps['decommission'] {
  return async (census, servingRuntimeId) => {
    const context = await resolveOrcadRemoteContext(target, transport)
    const slot = managedOrcadSlot(context, ORCAD_MANAGED_REMOTE_PORT)
    const active = context.activationRecord.active
    if (active) {
      const stopTarget = await readRemoteOrcadManagedStopTarget(slot, active)
      const recordedRuntimeId = stopTarget.state === 'ready' ? stopTarget.context.runtimeId : null
      if (!servingRuntimeId || recordedRuntimeId !== servingRuntimeId) {
        return {
          outcome: 'refused',
          verdict: 'unverifiable',
          code: 'orcad_wsl_host_serving_instance_unproven',
          reason:
            'the orcad this computer was connected to is not the one the distro records as active, so Orca could not prove it stopped.'
        }
      }
    }
    return decommissionRemoteOrcad({ ...slot, record: context.activationRecord, census })
  }
}
