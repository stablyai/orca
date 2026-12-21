import { UNFLUSHED_SETTLE_MS } from './transcript-watching/transcript-watch-contract'
import { subscribeOpenCodeNativeChatTranscript } from './transcript-history/opencode/transcript-opencode-subscribe'
import { resolveNativeChatTranscriptAgent } from '../../shared/native-chat/native-chat-agent-support'
import type { NativeChatMessage } from '../../shared/native-chat/native-chat-types'
import {
  needsWslHostResolution,
  toHostReadableTranscriptPath,
  type WslTranscriptResolutionSnapshot
} from './transcript-discovery/host-readable-transcript-path'
import { parseSubagentTranscriptSessionId } from '../../shared/agent-session/subagents/pi-family-subagent-transcript'
import { resolveSessionFilePath } from './session-file-resolver'
import { installCompressedTranscriptWatcher } from './transcript-watching/compressed-transcript-watcher'
import { installTranscriptWatcher } from './transcript-watching/transcript-watch-engine'
import type {
  NativeChatTranscriptSubscription,
  SubscribeNativeChatTranscriptArgs
} from './transcript-watching/transcript-watch-contract'
import { nativeChatLineDecoderForAgent } from './transcript-tail-reader'
import {
  WslTranscriptFsError,
  wslTranscriptFsRefusal
} from './transcript-filesystem/wsl-transcript-fs-error'
import { observeRunningWslDistros } from './transcript-filesystem/wsl-transcript-running-observer'
import { isZstdTranscriptPath } from './transcript-streaming/transcript-zstd-decompression'
import {
  isAcceptedHookTranscriptPath,
  resolveHookTranscriptPath
} from './transcript-discovery/codex-transcript-path-resolution'

/** Unresolved files retry; native watch failure still permits reconciliation-only mode. */
async function attemptInstall(
  args: SubscribeNativeChatTranscriptArgs,
  decode: (line: string, fallbackId: string) => NativeChatMessage | null,
  signal?: AbortSignal
): Promise<NativeChatTranscriptSubscription | null> {
  const opts = { ...args, includeCompressedCodex: args.includeCompressedCodex ?? true }
  const filePath =
    args.filePath ?? (await resolveSessionFilePath(args.agent, args.sessionId, opts, signal))
  signal?.throwIfAborted()
  if (!filePath) {
    return null
  }
  if (isZstdTranscriptPath(filePath)) {
    return installCompressedTranscriptWatcher(filePath, decode, args, signal)
  }
  const installed = await installTranscriptWatcher(filePath, decode, args, signal)
  if (signal?.aborted) {
    installed?.unsubscribe()
    signal.throwIfAborted()
  }
  return installed
}

// First flush may take minutes; poll exact hook paths often and expensive session-ID discovery less often.
const INITIAL_RESOLVE_POLL_MS = 500
const MAX_RESOLVE_POLL_MS = 5_000
const FALLBACK_RESOLVE_POLL_MS = 5_000
// ID discovery probes every project bucket; a transcript still missing after a minute rarely appears soon.
const SLOW_RESOLVE_AFTER_MS = 60_000
const SLOW_RESOLVE_POLL_MS = 30_000

const allowCompressed = (args: SubscribeNativeChatTranscriptArgs) =>
  resolveNativeChatTranscriptAgent(args.agent) === 'codex' && args.includeCompressedCodex !== false

function exactTranscriptPath(args: SubscribeNativeChatTranscriptArgs): string | null {
  const path = args.transcriptPath?.trim()
  return path && isAcceptedHookTranscriptPath(path, allowCompressed(args)) ? path : null
}

/** Return a live subscription while resolve/install retries; pending feedback must not claim settled history. */
function subscribeViaResolvePoll(
  args: SubscribeNativeChatTranscriptArgs,
  decode: (line: string, fallbackId: string) => NativeChatMessage | null,
  initialRefusal: WslTranscriptFsError | null = null
): NativeChatTranscriptSubscription {
  let closed = false
  let installed: NativeChatTranscriptSubscription | null = null
  let pollTimer: ReturnType<typeof setTimeout> | null = null
  let delay = args.resolvePollIntervalMs ?? INITIAL_RESOLVE_POLL_MS
  const subscribedAt = Date.now()
  let lastFallbackResolveAt = subscribedAt
  const exactPath = exactTranscriptPath(args)
  const exactPathNeedsWslResolution = exactPath !== null && needsWslHostResolution(exactPath)
  // Lazily translate WSL guest paths so exact-path retries avoid the slower ID scan.
  let hostReadableExactPath: string | null = null
  // Latch only after actual delivery; absent callbacks must not suppress future feedback.
  let gateErrorEmitted = false
  let settled = false
  let settleTimer: ReturnType<typeof setTimeout> | null = null
  const resolveController = new AbortController()
  let stopWslObservation = (): void => {}

  function stopSettleTimer(): void {
    if (settleTimer) {
      clearTimeout(settleTimer)
      settleTimer = null
    }
  }

  /** Pending is not an empty snapshot: retained history and transcript-dependent consumers must stay intact. */
  function settleUnflushed(): void {
    settleTimer = null
    if (closed || settled || installed || !args.onTranscriptPending) {
      return
    }
    settled = true
    args.onTranscriptPending()
  }

  if (args.onTranscriptPending) {
    settleTimer = setTimeout(settleUnflushed, UNFLUSHED_SETTLE_MS)
    settleTimer.unref?.()
  }

  function emitGateError(error: WslTranscriptFsError): void {
    if (gateErrorEmitted || !args.onInitialSnapshot) {
      return
    }
    gateErrorEmitted = true
    settled = true
    stopSettleTimer()
    args.onInitialSnapshot([], false, 0, error.message)
  }

  const subagentWslDistro =
    parseSubagentTranscriptSessionId(args.sessionId) && args.wslDistro?.trim()
      ? args.wslDistro.trim()
      : null

  function fallbackResolveIntervalMs(now: number): number {
    return now - subscribedAt < SLOW_RESOLVE_AFTER_MS
      ? FALLBACK_RESOLVE_POLL_MS
      : SLOW_RESOLVE_POLL_MS
  }

  function scheduleAttempt(): void {
    if (closed || exactPathNeedsWslResolution) {
      return
    }
    const now = Date.now()
    const interval = fallbackResolveIntervalMs(now)
    // Without a hook or known file path every attempt is ID discovery, so it follows the discovery cadence once slow.
    const discoversById = !exactPath && !args.filePath
    const wait = exactPath
      ? Math.min(delay, Math.max(0, interval - (now - lastFallbackResolveAt)))
      : Math.max(delay, discoversById && interval === SLOW_RESOLVE_POLL_MS ? interval : 0)
    pollTimer = setTimeout(() => {
      pollTimer = null
      void runAttempt()
    }, wait)
    // Unresolved sessions must not keep headless host shutdown alive.
    pollTimer.unref?.()
    if (args.resolvePollIntervalMs === undefined) {
      delay = Math.min(delay * 2, MAX_RESOLVE_POLL_MS)
    }
  }

  async function runAttempt(wslSnapshot?: WslTranscriptResolutionSnapshot): Promise<void> {
    if (closed || installed) {
      return
    }
    let result: NativeChatTranscriptSubscription | null
    const now = Date.now()
    const fallbackDue = !exactPath || now - lastFallbackResolveAt >= fallbackResolveIntervalMs(now)
    try {
      if (exactPath && !hostReadableExactPath) {
        if (!exactPathNeedsWslResolution) {
          // Native install handles missing paths; avoid another probe per tick.
          hostReadableExactPath = exactPath
        } else if (wslSnapshot) {
          // Raw guest paths on Windows can bind a local look-alike on the current drive.
          hostReadableExactPath = await resolveHookTranscriptPath(
            exactPath,
            allowCompressed(args),
            (candidate) =>
              toHostReadableTranscriptPath(candidate, {
                signal: resolveController.signal,
                wslDistro: args.wslDistro,
                wslSnapshot
              }),
            resolveController.signal
          )
        }
      }
      result = hostReadableExactPath
        ? await attemptInstall(
            { ...args, filePath: hostReadableExactPath },
            decode,
            resolveController.signal
          )
        : null
      if (!result && exactPathNeedsWslResolution) {
        hostReadableExactPath = null
      }
      const allowSubagentWslParentFallback =
        subagentWslDistro !== null &&
        Boolean(
          wslSnapshot?.runningDistros.some(
            (distro) => distro.toLowerCase() === subagentWslDistro.toLowerCase()
          )
        )
      if (
        !result &&
        fallbackDue &&
        (!exactPathNeedsWslResolution || allowSubagentWslParentFallback)
      ) {
        lastFallbackResolveAt = now
        result = await attemptInstall(args, decode, resolveController.signal)
      }
    } catch (error) {
      if (exactPathNeedsWslResolution) {
        hostReadableExactPath = null
      }
      // Retry transient failures without escaping void runAttempt; show WSL refusal once while recovery continues.
      // Use instanceof: wslTranscriptFsRefusal rethrows unrelated errors and would kill this loop.
      if (error instanceof WslTranscriptFsError) {
        emitGateError(error)
      }
      result = null
    }
    if (closed) {
      result?.unsubscribe()
      return
    }
    if (result) {
      installed = result
      stopWslObservation()
      stopWslObservation = () => {}
      stopSettleTimer()
      return
    }
    scheduleAttempt()
  }

  // A stopped distro shows its refusal now, not a pending transcript, while recovery continues.
  if (initialRefusal && args.onInitialSnapshot) {
    emitGateError(initialRefusal)
  }
  if (exactPathNeedsWslResolution) {
    stopWslObservation = observeRunningWslDistros((runningDistros) =>
      runAttempt({ runningDistros: [...runningDistros] })
    )
  } else {
    scheduleAttempt()
  }

  return {
    watching: true,
    unsubscribe: () => {
      if (closed) {
        return
      }
      closed = true
      resolveController.abort()
      stopWslObservation()
      stopWslObservation = () => {}
      stopSettleTimer()
      if (pollTimer) {
        clearTimeout(pollTimer)
        pollTimer = null
      }
      installed?.unsubscribe()
      installed = null
    }
  }
}

/** Tail appends and reset offsets on replacement; unresolved first flushes retry until teardown. */
export async function subscribeNativeChatTranscript(
  args: SubscribeNativeChatTranscriptArgs,
  setupSignal?: AbortSignal
): Promise<NativeChatTranscriptSubscription> {
  setupSignal?.throwIfAborted()
  if (resolveNativeChatTranscriptAgent(args.agent) === 'opencode') {
    return subscribeOpenCodeNativeChatTranscript(
      args,
      setupSignal,
      {},
      args.agent === 'zcode' ? 'zcode' : undefined
    )
  }
  const decode = nativeChatLineDecoderForAgent(args.agent)
  if (!decode) {
    return { unsubscribe: () => {}, watching: false }
  }
  // Blank targets can never resolve; do not poll forever.
  if (!args.filePath && !args.sessionId.trim()) {
    return { unsubscribe: () => {}, watching: false }
  }

  let installed: NativeChatTranscriptSubscription | null
  let refusal: WslTranscriptFsError | null = null
  try {
    installed = await attemptInstall(args, decode, setupSignal)
  } catch (error) {
    setupSignal?.throwIfAborted()
    // Gate refusal must enter retry polling rather than fail subscription setup.
    refusal = wslTranscriptFsRefusal(error) // rethrows non-gate failures
    installed = null
  }
  if (installed) {
    return installed
  }
  setupSignal?.throwIfAborted()
  return subscribeViaResolvePoll(args, decode, refusal)
}
