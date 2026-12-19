import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  isSameAgentProcess,
  readHookAgentProcess
} from '../../../agent-status/process/agent-process-presence'
import type { AntigravityChildWork } from '../../listener-event'
import type { HookListenerState } from '../../listener-state'
import { isDefinitiveAbsence } from '../../../errors/definitive-filesystem-absence'
import {
  isAntigravityChildConversationHook,
  isAntigravityConversationUuid
} from './antigravity-event-rules'
import {
  prefetchedAntigravitySideConversation,
  type AntigravityTranscriptOrigin
} from './antigravity-transcript-prefetch-scope'
import { withAntigravityTranscriptReadSlot } from './antigravity-transcript-read-slots'

const TRANSCRIPT_PATH_RE =
  /^(.*[^\\/])[\\/]+brain[\\/]+([^\\/]+)[\\/]\.system_generated[\\/]logs(?:[\\/]chunks[\\/]transcript(?:_full)?)?[\\/][^\\/]+$/i

function readAntigravityAppDataDir(
  transcriptPath: string | undefined,
  conversationId: string
): string | undefined {
  const match = transcriptPath ? TRANSCRIPT_PATH_RE.exec(transcriptPath) : null
  return match?.[2] === conversationId ? match[1] : undefined
}

type AntigravityPresenceLocks = { incoming: string; root: string }

/** Lock files sit beside `brain/`, so the hook's transcript path (or the root's, for a pathless hook) names their dir. */
function readAntigravityPresenceLocks(options: {
  knownRootId: string
  conversationId: string
  transcriptPath?: string
  knownRootTranscriptPath?: string
}): AntigravityPresenceLocks | undefined {
  const { knownRootId, conversationId, transcriptPath } = options
  if (
    !isAntigravityConversationUuid(conversationId) ||
    !isAntigravityConversationUuid(knownRootId)
  ) {
    return undefined
  }
  const appDataDir = transcriptPath
    ? readAntigravityAppDataDir(transcriptPath, conversationId)
    : readAntigravityAppDataDir(options.knownRootTranscriptPath, knownRootId)
  return appDataDir
    ? {
        incoming: join(appDataDir, 'presence', `${conversationId}.lock`),
        root: join(appDataDir, 'presence', `${knownRootId}.lock`)
      }
    : undefined
}

async function hasLockFile(lockPath: string): Promise<boolean | undefined> {
  try {
    await lstat(lockPath)
    return true
  } catch (error) {
    return isDefinitiveAbsence(error) ? false : undefined
  }
}

/** agy creates `<appData>/presence/<cid>.lock` once a conversation is foreground (/new, /resume) and never deletes it; a /btw side chat never creates one. */
async function isAntigravitySideConversation(locks: AntigravityPresenceLocks): Promise<boolean> {
  return (await hasLockFile(locks.incoming)) === false && (await hasLockFile(locks.root)) === true
}

/** Subagent work, a /btw side chat the pane ignores, or the pane's root conversation. */
export function routeAntigravityConversationHook(
  payload: Record<string, unknown>,
  conversationId: string | undefined,
  knownRootId: string | undefined,
  existingWork: AntigravityChildWork | undefined,
  origin: AntigravityTranscriptOrigin
): 'child' | 'side' | 'root' {
  if (
    isAntigravityChildConversationHook(payload, conversationId, knownRootId, existingWork, origin)
  ) {
    return 'child'
  }
  // The root can change between the async prefetch and this sync pass, so re-check it here.
  return knownRootId &&
    conversationId !== knownRootId &&
    prefetchedAntigravitySideConversation(conversationId)
    ? 'side'
    : 'root'
}

/** Runs in the transcript read-slot pool so lock probes share its concurrency bound and abort. */
export async function probeAntigravitySideConversation(options: {
  state: HookListenerState
  paneKey: string
  knownRootId: string
  conversationId: string
  transcriptPath?: string
  agentProcess?: unknown
  wanted: () => boolean
  signal?: AbortSignal
}): Promise<boolean> {
  const { state, paneKey, knownRootId, conversationId, transcriptPath, wanted, signal } = options
  const lastStatus = state.lastStatusByPaneKey.get(paneKey)
  // An ended root's lock file outlives its process, so it says nothing about the next one's hooks.
  if (lastStatus?.agentPresence?.ended) {
    return false
  }
  // Identity comparison only; a process from another PID namespace still names its sender.
  const incomingProcess = readHookAgentProcess('antigravity', options.agentProcess)
  const knownProcess = lastStatus?.agentPresence?.process
  if (knownProcess && incomingProcess && !isSameAgentProcess(knownProcess, incomingProcess)) {
    return false
  }
  const locks = readAntigravityPresenceLocks({
    knownRootId,
    conversationId,
    transcriptPath,
    knownRootTranscriptPath:
      lastStatus?.payload.agentType === 'antigravity'
        ? lastStatus.providerSession?.transcriptPath
        : undefined
  })
  if (!locks) {
    return false
  }
  return withAntigravityTranscriptReadSlot(
    paneKey,
    wanted,
    () => isAntigravitySideConversation(locks),
    false,
    { path: locks.incoming, signal, state }
  )
}
