/** Unknown failures, including older hosts without census support, stay unverifiable and never mean zero live terminals. */
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  ORCAD_MANAGED_STOP_FENCE_RUNTIME_CAPABILITY,
  ORCAD_TERMINAL_CENSUS_RUNTIME_CAPABILITY
} from '../../../shared/remote-runtime/protocol/orcad-runtime-capabilities'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import type { PairedRuntimeConnection } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import {
  getPreferredPairedRuntimeConnection,
  type KnownRuntimeEnvironment
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  ORCAD_TERMINAL_CENSUS_METHOD,
  OrcadTerminalCensusSchema,
  type OrcadTerminalCensus,
  UNVERIFIABLE_ORCAD_TERMINAL_CENSUS
} from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { sendRemoteRuntimeRequestOnSocket } from '../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import type { OrcadActivationRecord } from '../activation/orcad-activation-record'
import { ensureOrcadManagedTunnel } from './orcad-managed-tunnel'
import { verifyOrcadManagedServing } from './orcad-managed-serving-verify'

export type OrcadTerminalCensusRequestOptions = {
  releaseFinishedAutomationTerminals?: boolean
  assessChatRestart?: boolean
  keepRunningTurns?: boolean
  pauseChatSends?: boolean
  /** Close the server's terminal admission this long before counting; 0 reopens it. */
  closeAdmissionForMs?: number
  admissionFenceId?: string
}

/** Wake idle servers behind ensured tunnels; failed wake/tunnel stays unverifiable. */
export async function collectManagedTerminalCensus(
  userDataPath: string,
  environment: KnownRuntimeEnvironment,
  record: OrcadActivationRecord,
  timeoutMs?: number,
  options: OrcadTerminalCensusRequestOptions = {}
): Promise<OrcadTerminalCensus> {
  if (!record.active) {
    return { liveSessions: 0, startedSinceActivation: 0, daemonProtocolVersion: null }
  }
  const activatedAt = record.activatedAt ? Date.parse(record.activatedAt) : Number.NaN
  if (!Number.isFinite(activatedAt) || activatedAt < 0) {
    return UNVERIFIABLE_ORCAD_TERMINAL_CENSUS
  }
  try {
    // Use the tunnel's returned pairing; re-pairing may have retired the caller's token.
    const current = await ensureOrcadManagedTunnel(userDataPath, environment.id)
    // Wake before census, except for reopen: a stopped server has no admission to release.
    if (options.closeAdmissionForMs !== 0) {
      await verifyOrcadManagedServing(userDataPath, environment.id)
    }
    return await requestOrcadTerminalCensus(
      getPreferredPairedRuntimeConnection(current),
      activatedAt,
      timeoutMs,
      options
    )
  } catch {
    return UNVERIFIABLE_ORCAD_TERMINAL_CENSUS
  }
}

export async function requestOrcadTerminalCensus(
  connection: PairedRuntimeConnection,
  activatedAt: number,
  requestedTimeoutMs?: number,
  options: OrcadTerminalCensusRequestOptions = {}
): Promise<OrcadTerminalCensus> {
  try {
    // The final count may wait for spawns, daemon inventory and idle provider confirmation.
    const timeoutMs =
      requestedTimeoutMs ??
      (options.assessChatRestart && options.closeAdmissionForMs ? 25_000 : 15_000)
    const deadline = Date.now() + timeoutMs
    const response = await sendRemoteRuntimeRequestOnSocket<unknown>(
      connection,
      ORCAD_TERMINAL_CENSUS_METHOD,
      {
        activatedAt,
        ...(options.releaseFinishedAutomationTerminals
          ? { releaseFinishedAutomationTerminals: true }
          : {}),
        ...(options.assessChatRestart ? { assessChatRestart: true } : {}),
        ...(options.keepRunningTurns ? { keepRunningTurns: true } : {}),
        ...(options.pauseChatSends ? { pauseChatSends: true } : {}),
        // Older servers safely omit both unsupported admission request and reply fields.
        ...(options.closeAdmissionForMs === undefined
          ? {}
          : { closeAdmissionForMs: options.closeAdmissionForMs }),
        ...(options.admissionFenceId ? { admissionFenceId: options.admissionFenceId } : {})
      },
      timeoutMs,
      undefined,
      (status) => {
        if (
          !status.ok ||
          !status.result.capabilities?.includes(ORCAD_TERMINAL_CENSUS_RUNTIME_CAPABILITY)
        ) {
          throw new Error('This host’s Orca server does not report a terminal census.')
        }
        if (
          options.admissionFenceId &&
          !status.result.capabilities?.includes(ORCAD_MANAGED_STOP_FENCE_RUNTIME_CAPABILITY)
        ) {
          throw new Error(
            'This host’s Orca server does not support a managed stop admission fence.'
          )
        }
      },
      undefined,
      ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
      undefined,
      undefined
    )
    if (!response.ok) {
      return UNVERIFIABLE_ORCAD_TERMINAL_CENSUS
    }
    const census: OrcadTerminalCensus = {
      ...OrcadTerminalCensusSchema.parse(response.result),
      answered: true
    }
    if (
      !options.assessChatRestart ||
      census.updateBlockingChats !== undefined ||
      census.chatSessions === undefined
    ) {
      return census
    }
    // Older hosts count all attached providers. Only the same runtime's quit assessment can clear that hold.
    const { chatSessions, liveSessions, liveRelays } = census
    const fallback =
      chatSessions === 0 && !liveRelays
        ? census
        : { ...census, updateBlockingChats: chatSessions || null }
    if (
      chatSessions === null ||
      (chatSessions === 0 && !liveRelays) ||
      census.inProcessSessions !== 0 ||
      liveSessions === null ||
      (options.closeAdmissionForMs !== undefined &&
        (!options.closeAdmissionForMs || !census.admissionClosedUntil))
    ) {
      return fallback
    }
    const impact = await legacyRestartImpact(
      connection,
      response._meta.runtimeId,
      deadline - Date.now()
    )
    if (!impact || (!impact.chats.length && (!liveRelays || liveSessions < liveRelays))) {
      return fallback
    }
    const title = impact.chats.find((chat) => chat.title)?.title
    return {
      ...census,
      updateBlockingChats: impact.chats.length,
      ...(impact.chats.length === 0 ? { legacyChatHandoff: true as const } : {}),
      ...(title ? { firstBlockingChatTitle: title } : {})
    }
  } catch {
    return UNVERIFIABLE_ORCAD_TERMINAL_CENSUS
  }
}

const LegacyRestartImpact = lazyZodSchema(() =>
  z.object({
    chats: z.array(z.object({ title: z.string().nullable() })),
    terminalPtyIds: z.tuple([]),
    // Earlier impact responses could omit a chat starting without a provider yet.
    plainSshTerminals: z.tuple([])
  })
)

/** Older servers know quit's handback rules but count every loaded agent in their census. */
async function legacyRestartImpact(
  connection: PairedRuntimeConnection,
  runtimeId: string,
  timeoutMs: number
): Promise<z.infer<typeof LegacyRestartImpact> | null> {
  if (timeoutMs <= 0) {
    return null
  }
  const impact = await sendRemoteRuntimeRequestOnSocket<unknown>(
    connection,
    'updater.restartImpact',
    undefined,
    timeoutMs,
    undefined,
    undefined,
    undefined,
    ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES
  ).catch(() => null)
  if (!impact?.ok || !runtimeId || impact._meta.runtimeId !== runtimeId) {
    return null
  }
  const parsed = LegacyRestartImpact.safeParse(impact.result)
  return parsed.success ? parsed.data : null
}
