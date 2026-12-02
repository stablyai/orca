/** Stop terminals by handle, then managed-decommission orcad/daemon. Claim stopped only with zero-session census, exact serving-orcad identity and retired daemon evidence. */
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { errorMessage } from '../../../shared/errors/error-message'
import type { OrcadDecommissionResult } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-decommission'
import { ORCAD_MANAGED_REMOTE_PORT } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import type { OrcadTerminalCensus } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import type { RuntimeTerminalListResult } from '../../../shared/terminal/runtime/runtime-terminal-contracts'
import { wslHostServerStopReason } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import type { WslHostServerStop } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import { readRemoteOrcadManagedStopTarget } from '../../managed-server/lifecycle/orcad-managed-remote-stop'
import { managedOrcadSlot } from '../../managed-server/lifecycle/orcad-managed-runtime-context'
import { resolveOrcadRemoteContext } from '../../managed-server/install/orcad-remote-context'
import { decommissionRemoteOrcad } from '../../managed-server/install/orcad-remote-decommission'
import type { OrcadTerminalCensusRequestOptions } from '../../managed-server/lifecycle/orcad-terminal-census-client'
import {
  ORCAD_SETTLE_WSL_CHATS_METHOD,
  OrcadSettleWslChatsResultSchema
} from '../../../shared/remote-runtime/orcad-lifecycle/orcad-wsl-explicit-stop'
import { ORCAD_WSL_EXPLICIT_STOP_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/orcad-runtime-capabilities'
import type { WslOrcadHostTarget } from '../orcad/wsl-orcad-host-target'
import { readWslHostPeerDesktops, type WslHostPeerDesktops } from './wsl-host-peer-desktops'
import { wslHostClientInstanceId } from './wsl-host-client-instance'

const CENSUS_ATTEMPTS = 20
const CENSUS_INTERVAL_MS = 250

/** A terminal Orca asked to close but that may still run, named so the user can find it. */
export type WslHostTerminalLeftover = { handle: string; worktreeId: string; reason: string }

export type WslHostServerStopSteps = {
  /** Which other desktops share this server; throws when it can't say. */
  peerDesktops: () => Promise<WslHostPeerDesktops>
  /** Closes every terminal orcad runs; returns the ones that refused instead of stopping. */
  endTerminals: () => Promise<WslHostTerminalLeftover[]>
  /** Installed only by an explicit desktop stop against a host that supports it. */
  settleChats?: () => Promise<ReturnType<typeof OrcadSettleWslChatsResultSchema.parse>>
  census: () => Promise<OrcadTerminalCensus>
  /** The runtime id of the orcad the bridge is serving; read before the bridge closes. */
  servingRuntimeId: () => Promise<string | null>
  /** After the bridge closed: liveness must not see this exit as a crash to recover. */
  closeBridge: () => Promise<void>
  decommission: (
    census: OrcadTerminalCensus,
    servingRuntimeId: string | null
  ) => Promise<OrcadDecommissionResult>
  /** Keep this stop's paired bridge available during the final fenced recount and release. */
  keepBridgeThroughStop?: boolean
  sleep?: (ms: number) => Promise<void>
  /** A census that already waits on its own needs no retries; default 20, 250 ms apart. */
  censusAttempts?: number
}

function describeLeftovers(leftovers: readonly WslHostTerminalLeftover[]): string {
  return leftovers
    .map((leftover) => `${leftover.handle} (${leftover.worktreeId}): ${leftover.reason}`)
    .join('; ')
}

export async function stopWslHostServer(steps: WslHostServerStopSteps): Promise<WslHostServerStop> {
  const sleep = steps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  const problems: string[] = []
  // Anything proven still running makes the stop `live`; only doubt leaves it `unverifiable`.
  let provenLive = false
  // Another Orca using this server keeps it: only this desktop lets go (R39).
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
  if (peers.kind === 'none' && steps.settleChats) {
    const chats = await steps.settleChats().catch(() => null)
    if (chats?.peers.length) {
      return { stopped: true, keptForOtherDesktops: chats.peers.map(({ name }) => name) }
    }
    if (chats?.leftover !== 0) {
      return {
        stopped: false,
        verdict: chats?.leftover ? 'live' : 'unverifiable',
        reason: 'Orca could not finish closing this host’s chats. Its server kept running.'
      }
    }
    const rechecked = await steps.peerDesktops().catch(() => null)
    if (rechecked?.kind !== 'none') {
      return rechecked?.kind === 'shared'
        ? { stopped: true, keptForOtherDesktops: rechecked.names }
        : {
            stopped: false,
            verdict: 'unverifiable',
            ...wslHostServerStopReason('peerCheckFailed', { detail: 'The peer check changed.' })
          }
    }
  }
  let leftovers: WslHostTerminalLeftover[] = []
  try {
    leftovers = await steps.endTerminals()
  } catch (error) {
    problems.push(`Orca couldn’t list the host’s terminals: ${errorMessage(error)}`)
  }
  if (steps.keepBridgeThroughStop && peers.kind === 'none') {
    const rechecked = await steps.peerDesktops().catch(() => null)
    if (rechecked?.kind === 'shared') {
      return { stopped: true, keptForOtherDesktops: rechecked.names }
    }
    if (rechecked?.kind !== 'none') {
      return {
        stopped: false,
        verdict: 'unverifiable',
        ...wslHostServerStopReason('peerCheckFailed', { detail: 'The peer check changed.' })
      }
    }
  }
  // PTY close is not shell-exit proof; wait for zero-session census.
  let census = await steps.census()
  const attempts = steps.censusAttempts ?? CENSUS_ATTEMPTS
  for (let attempt = 1; attempt < attempts && census.liveSessions !== 0; attempt += 1) {
    await sleep(CENSUS_INTERVAL_MS)
    census = await steps.census()
  }
  const servingRuntimeId = await steps.servingRuntimeId().catch(() => null)
  if (!steps.keepBridgeThroughStop) {
    await steps.closeBridge()
  }
  if (leftovers.length > 0) {
    provenLive = true
    problems.push(`Terminals that refused to close: ${describeLeftovers(leftovers)}`)
  }
  if (census.liveSessions !== null && census.liveSessions > 0) {
    provenLive = true
  }
  if (census.liveSessions !== 0) {
    problems.push(
      census.liveSessions === null
        ? 'The terminal daemon did not answer a session count.'
        : `${census.liveSessions} terminal session${census.liveSessions === 1 ? '' : 's'} kept running.`
    )
  }
  // Once an explicit stop has unproven work, a clean census cannot replace that evidence.
  const result =
    steps.keepBridgeThroughStop && problems.length > 0
      ? null
      : await steps.decommission(census, servingRuntimeId)
  if (result?.outcome === 'refused') {
    provenLive ||= result.verdict === 'live'
    problems.push(`Orca’s server kept running: ${result.reason}`)
  } else if (result && result.retirement !== 'retired') {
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
  openStop: (
    environmentId: string,
    localPort: number,
    current: () => boolean
  ) => Promise<WslHostStopConnection>
}

export type WslHostStopConnection = {
  runtimeId: string
  capabilities: readonly string[]
  call: (method: string, params: unknown, timeoutMs?: number) => Promise<unknown>
  census: (options?: OrcadTerminalCensusRequestOptions) => Promise<OrcadTerminalCensus>
  close: () => void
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
  access: Pick<WslHostRuntimeAccess, 'call' | 'census'>,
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

export function wslHostExplicitStopSteps(connection: WslHostStopConnection, environmentId: string) {
  const steps = wslHostRuntimeStopSteps(
    {
      call: (_id, method, params) => connection.call(method, params),
      census: () => connection.census()
    },
    environmentId
  )
  const modern = connection.capabilities.includes(ORCAD_WSL_EXPLICIT_STOP_RUNTIME_CAPABILITY)
  return {
    ...steps,
    peerDesktops: () =>
      readWslHostPeerDesktops(connection.call, undefined, connection.capabilities),
    servingRuntimeId: async () => connection.runtimeId,
    ...(modern
      ? {
          settleChats: async () =>
            OrcadSettleWslChatsResultSchema.parse(
              await connection.call(
                ORCAD_SETTLE_WSL_CHATS_METHOD,
                {
                  runtimeId: connection.runtimeId,
                  clientInstanceId: wslHostClientInstanceId()
                },
                45_000
              )
            )
        }
      : {})
  }
}

/** Decommission only the instance the bridge served. The lock rechecks it immediately before dispatch. */
export function decommissionWslHostOrcad(
  target: WslOrcadHostTarget,
  transport: OrcadHostTransport,
  paired?: WslHostStopConnection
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
    return decommissionRemoteOrcad({
      ...slot,
      record: context.activationRecord,
      census,
      ...(paired && servingRuntimeId
        ? {
            fencedCensus: paired.census,
            expectedRuntimeId: servingRuntimeId,
            requireFencedStop: paired.capabilities.includes(
              ORCAD_WSL_EXPLICIT_STOP_RUNTIME_CAPABILITY
            )
          }
        : {})
    })
  }
}
