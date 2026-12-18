// Session and terminal target resolution for Antigravity Swarm RPCs and live watchers.

import { z } from 'zod'
import { isLocalHookConnectionId } from '../../../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import type { BotShareMethodAccess } from '../../../../../shared/bots/bot-share-rpc-methods'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type {
  AntigravitySwarmReadError,
  SwarmTarget
} from '../../../../../shared/rpc-contract/antigravity-swarm/antigravity-swarm-params'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import { agentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import {
  isValidSwarmConversationId,
  locateSwarmInBrainDirs,
  resolveSessionSwarmBrainDirs,
  resolveTerminalSwarmBrainDirs,
  type LocatedSwarm
} from '../../../../antigravity/antigravity-swarm-paths'
import type { SwarmWatcherTargetResolver } from '../../../../antigravity/antigravity-swarm-watcher'
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'
import type { RpcContext } from '../../core'
import { requireInstalledStructuredHost } from '../structured-sessions/creation/structured-agent-session-gate'

const BRAIN_TRANSCRIPT_RE = /^(.*[^\\/])[\\/]+brain[\\/]+.+$/i

const SwarmTargetShareEnvelope = lazyZodSchema(() =>
  z.looseObject({
    target: z.looseObject({
      kind: z.string(),
      sessionId: z.string().optional()
    })
  })
)

export const SHARE_BY_SWARM_TARGET: BotShareMethodAccess = {
  kind: 'chat',
  sessionId: (params) => {
    const parsed = SwarmTargetShareEnvelope.safeParse(params).data
    return parsed?.target.kind === 'session' ? parsed.target.sessionId : undefined
  }
}

export type SwarmTargetResolution =
  | { ok: true; located: LocatedSwarm | null }
  | { ok: false; error: AntigravitySwarmReadError }

function extractAppDataDirFromTranscript(transcriptPath: string | undefined): string | undefined {
  if (!transcriptPath) {
    return undefined
  }
  return BRAIN_TRANSCRIPT_RE.exec(transcriptPath)?.[1] || undefined
}

async function locateSessionSwarm(
  record: NonNullable<
    ReturnType<
      Awaited<ReturnType<typeof requireInstalledStructuredHost>>['deps']['store']['getConversation']
    >
  >,
  sessionId: string,
  dataDirectory: string
): Promise<SwarmTargetResolution> {
  if (record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID || record.location.wslDistro) {
    return { ok: false, error: 'unsupported_location' }
  }
  if (record.provider !== 'antigravity') {
    return { ok: true, located: null }
  }
  const brainDirs = resolveSessionSwarmBrainDirs({
    sessionId,
    accountHome: record.accountHome,
    dataDirectory
  })
  const seen = new Set<string>()
  for (let i = record.providerHandleChain.length - 1; i >= 0; i -= 1) {
    const nativeId = record.providerHandleChain[i]?.handle.nativeId
    if (!nativeId || seen.has(nativeId) || !isValidSwarmConversationId(nativeId)) {
      continue
    }
    seen.add(nativeId)
    const located = await locateSwarmInBrainDirs(brainDirs, nativeId)
    if (located) {
      return { ok: true, located }
    }
  }
  return { ok: true, located: null }
}

async function resolveSessionTarget(
  ctx: RpcContext,
  sessionId: string
): Promise<SwarmTargetResolution> {
  let host
  try {
    host = await requireInstalledStructuredHost(ctx, sessionId, true)
  } catch {
    return { ok: false, error: 'unavailable' }
  }
  const record = host.deps.store.getConversation(sessionId)
  if (!record) {
    return { ok: false, error: 'session_not_found' }
  }
  return locateSessionSwarm(record, sessionId, getProfileUserDataPath())
}

export async function resolveTerminalTarget(
  paneKey: string,
  explicitConversationId?: string
): Promise<SwarmTargetResolution> {
  const rows = agentHookServer.getStatusSnapshotForPane(paneKey)
  const agyRow = rows.find((row) => row.agentType === 'antigravity')
  if (!agyRow) {
    return { ok: true, located: null }
  }
  if (agyRow.connectionId !== undefined && !isLocalHookConnectionId(agyRow.connectionId)) {
    return { ok: false, error: 'unsupported_location' }
  }
  const recordedConvId = agyRow.providerSession?.id
  if (!recordedConvId || !isValidSwarmConversationId(recordedConvId)) {
    return { ok: true, located: null }
  }
  // Require the pane's recorded session to own any caller-supplied conversation ID.
  if (explicitConversationId !== undefined && explicitConversationId !== recordedConvId) {
    return { ok: true, located: null }
  }
  const extraAppDataDir = extractAppDataDirFromTranscript(agyRow.providerSession?.transcriptPath)
  const brainDirs = resolveTerminalSwarmBrainDirs(
    extraAppDataDir ? { extraAppDataDirs: [extraAppDataDir] } : undefined
  )
  return { ok: true, located: await locateSwarmInBrainDirs(brainDirs, recordedConvId) }
}

export async function resolveSwarmTarget(
  ctx: RpcContext,
  target: SwarmTarget
): Promise<SwarmTargetResolution> {
  return target.kind === 'session'
    ? resolveSessionTarget(ctx, target.sessionId)
    : resolveTerminalTarget(target.paneKey, target.conversationId)
}

export function buildSwarmWatcherResolver(
  ctx: RpcContext,
  target: SwarmTarget
): { key: string; resolver: SwarmWatcherTargetResolver } {
  if (target.kind === 'terminal') {
    const key = `terminal:${target.paneKey}:${target.conversationId ?? ''}`
    return {
      key,
      resolver: async () => {
        const res = await resolveTerminalTarget(target.paneKey, target.conversationId)
        return res.ok ? { ok: true, located: res.located } : { ok: false, reason: res.error }
      }
    }
  }
  return {
    key: `session:${target.sessionId}`,
    resolver: async () => {
      const res = await resolveSessionTarget(ctx, target.sessionId)
      return res.ok ? { ok: true, located: res.located } : { ok: false, reason: res.error }
    }
  }
}
