// Execution-host async RPC handlers for Antigravity Swarm reads, paging, member transcripts,
// safe chunked screenshot reads, and ref-counted streaming subscriptions.

import { z } from 'zod'
import type { BotShareMethodAccess } from '../../../../../shared/bots/bot-share-rpc-methods'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { remoteRpcContentBudget } from '../../../../../shared/remote-runtime/rpc/remote-rpc-content-budget'
import {
  AntigravitySwarmMemberTranscriptParams,
  AntigravitySwarmMessagesParams,
  AntigravitySwarmReadFrameParams,
  AntigravitySwarmReadParams,
  AntigravitySwarmSubscribeParams,
  type AntigravitySwarmMemberTranscriptResult,
  type AntigravitySwarmMessagesResult,
  type AntigravitySwarmReadError,
  type AntigravitySwarmReadFrameResult,
  type AntigravitySwarmReadResult,
  type SwarmTarget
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
import { antigravitySwarmStore } from '../../../../antigravity/antigravity-swarm-store'
import {
  antigravitySwarmWatcher,
  type SwarmWatcherTargetResolver
} from '../../../../antigravity/antigravity-swarm-watcher'
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'
import { defineMethod, defineStreamingMethod, type RpcContext } from '../../core'
import { requireInstalledStructuredHost } from '../structured-sessions/creation/structured-agent-session-gate'
import { bindStructuredAgentSessionStream } from '../structured-sessions/subscriptions/structured-agent-session-status-stream'

const FRAME_REPLY_FIELDS_BYTES = 512
const BRAIN_TRANSCRIPT_RE = /^(.*[^\\/])[\\/]+brain[\\/]+.+$/i

const SwarmTargetShareEnvelope = lazyZodSchema(() =>
  z.looseObject({
    target: z.looseObject({
      kind: z.string(),
      sessionId: z.string().optional()
    })
  })
)

const SHARE_BY_SWARM_TARGET: BotShareMethodAccess = {
  kind: 'chat',
  sessionId: (params) => {
    const parsed = SwarmTargetShareEnvelope.safeParse(params).data
    return parsed?.target.kind === 'session' ? parsed.target.sessionId : undefined
  }
}

type TargetResolution =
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
): Promise<TargetResolution> {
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

async function resolveSessionTarget(ctx: RpcContext, sessionId: string): Promise<TargetResolution> {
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

async function resolveTerminalTarget(
  paneKey: string,
  explicitConversationId?: string
): Promise<TargetResolution> {
  const rows = agentHookServer.getStatusSnapshotForPane(paneKey)
  const agyRow = rows.find((row) => row.agentType === 'antigravity') ?? rows[0]
  if (agyRow && agyRow.connectionId != null) {
    return { ok: false, error: 'unsupported_location' }
  }
  const convId = explicitConversationId ?? agyRow?.providerSession?.id
  if (!convId || !isValidSwarmConversationId(convId)) {
    return { ok: true, located: null }
  }
  const extraAppDataDir = extractAppDataDirFromTranscript(agyRow?.providerSession?.transcriptPath)
  const brainDirs = resolveTerminalSwarmBrainDirs(
    extraAppDataDir ? { extraAppDataDirs: [extraAppDataDir] } : undefined
  )
  return { ok: true, located: await locateSwarmInBrainDirs(brainDirs, convId) }
}

async function resolveSwarmTarget(ctx: RpcContext, target: SwarmTarget): Promise<TargetResolution> {
  return target.kind === 'session'
    ? resolveSessionTarget(ctx, target.sessionId)
    : resolveTerminalTarget(target.paneKey, target.conversationId)
}

async function buildWatcherResolver(
  ctx: RpcContext,
  target: SwarmTarget
): Promise<{ key: string; resolver: SwarmWatcherTargetResolver }> {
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
  const key = `session:${target.sessionId}`
  let host: Awaited<ReturnType<typeof requireInstalledStructuredHost>> | null = null
  try {
    host = await requireInstalledStructuredHost(ctx, target.sessionId, true)
  } catch {
    host = null
  }
  const dataDirectory = getProfileUserDataPath()
  return {
    key,
    resolver: async () => {
      if (!host) {
        return { ok: false, reason: 'unavailable' }
      }
      const record = host.deps.store.getConversation(target.sessionId)
      if (!record) {
        return { ok: false, reason: 'session_not_found' }
      }
      const res = await locateSessionSwarm(record, target.sessionId, dataDirectory)
      return res.ok ? { ok: true, located: res.located } : { ok: false, reason: res.error }
    }
  }
}

let swarmSubSeq = 0

export const ANTIGRAVITY_SWARM_METHODS = [
  defineMethod({
    name: 'antigravitySwarm.read',
    permission: 'workspace',
    share: SHARE_BY_SWARM_TARGET,
    params: AntigravitySwarmReadParams,
    handler: async (params, ctx): Promise<AntigravitySwarmReadResult> => {
      const resolved = await resolveSwarmTarget(ctx, params.target)
      if (!resolved.ok) {
        return resolved
      }
      if (!resolved.located) {
        return { ok: true, status: 'none' }
      }
      return antigravitySwarmStore.readSwarm(resolved.located, {
        etag: params.etag,
        tail: params.tail,
        sinceSeq: params.sinceSeq,
        knownCount: params.knownCount,
        rosterKey: params.rosterKey,
        includeRaw: params.includeRaw
      })
    }
  }),
  defineMethod({
    name: 'antigravitySwarm.messages',
    permission: 'workspace',
    share: SHARE_BY_SWARM_TARGET,
    params: AntigravitySwarmMessagesParams,
    handler: async (params, ctx): Promise<AntigravitySwarmMessagesResult> => {
      const resolved = await resolveSwarmTarget(ctx, params.target)
      if (!resolved.ok) {
        return resolved
      }
      if (!resolved.located) {
        return { ok: true, stale: true, rosterKey: '' }
      }
      return antigravitySwarmStore.readEarlierMessages(resolved.located, {
        rosterKey: params.rosterKey,
        before: params.before,
        beforeSeq: params.beforeSeq,
        limit: params.limit,
        fromSeq: params.fromSeq
      })
    }
  }),
  defineMethod({
    name: 'antigravitySwarm.memberTranscript',
    permission: 'workspace',
    share: SHARE_BY_SWARM_TARGET,
    params: AntigravitySwarmMemberTranscriptParams,
    handler: async (params, ctx): Promise<AntigravitySwarmMemberTranscriptResult> => {
      const resolved = await resolveSwarmTarget(ctx, params.target)
      if (!resolved.ok) {
        return resolved
      }
      if (!resolved.located) {
        return { ok: false, error: 'session_not_found' }
      }
      return antigravitySwarmStore.readMemberTranscript(resolved.located, {
        memberName: params.memberName,
        limit: params.limit,
        beforeStep: params.beforeStep
      })
    }
  }),
  defineMethod({
    name: 'antigravitySwarm.readFrame',
    permission: 'workspace',
    share: SHARE_BY_SWARM_TARGET,
    params: AntigravitySwarmReadFrameParams,
    handler: async (params, ctx): Promise<AntigravitySwarmReadFrameResult> => {
      const resolved = await resolveSwarmTarget(ctx, params.target)
      if (!resolved.ok) {
        return resolved.error === 'unsupported_location'
          ? { ok: false, error: 'unsupported_location' }
          : { ok: false, error: 'not_found' }
      }
      if (!resolved.located) {
        return { ok: false, error: 'not_found' }
      }
      const budget =
        ctx.clientKind && ctx.requestId ? remoteRpcContentBudget(ctx.requestId) : undefined
      const windowBytes =
        budget === undefined ? undefined : Math.floor((budget - FRAME_REPLY_FIELDS_BYTES) / 4) * 3
      return antigravitySwarmStore.readFrame(resolved.located, {
        framePath: params.framePath,
        offset: params.offset,
        maxBytes: params.maxBytes,
        windowBytes
      })
    }
  }),
  defineStreamingMethod({
    name: 'antigravitySwarm.subscribe',
    permission: 'workspace',
    share: SHARE_BY_SWARM_TARGET,
    params: AntigravitySwarmSubscribeParams,
    handler: async (params, ctx, emit) => {
      const seq = ++swarmSubSeq
      const subscriptionId = `antigravity-swarm:${ctx.connectionId ?? 'local'}:${seq}`
      let dispose = (): void => {}
      const stream = bindStructuredAgentSessionStream(ctx, subscriptionId, () => dispose())
      if (stream.isClosed()) {
        return
      }
      const { key, resolver } = await buildWatcherResolver(ctx, params.target)
      if (stream.isClosed()) {
        return
      }
      dispose = antigravitySwarmWatcher.subscribe(key, resolver, {
        tail: params.tail,
        emit
      })
      if (stream.isClosed()) {
        dispose()
      }
    }
  })
] as const
