import { BoundedMap } from '#shared/collections/bounded-map'
import { throwIfSignalAborted } from '../../../shared/concurrency/abort-signal-reason'
import { onAgentCliUpdateFinished } from '../../agent-cli-update/agent-cli-update-events'
import { agentExecutableStamp } from '../../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'
import {
  neverThrowingStructuredAgentSessionLogger,
  type StructuredAgentSessionLogger
} from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import {
  acpFreshnessTarget,
  acpStampCacheKey,
  captureExecutableStampWithRetry,
  readExecutableStampOnce,
  type AcpFreshnessTarget,
  type AcpLaunchFreshnessInput
} from './acp-launched-cli-stamp-probe'

export type { AcpLaunchFreshnessInput } from './acp-launched-cli-stamp-probe'

const STAMP_CACHE_TTL_MS = 500
const STAMP_READ_TIMEOUT_MS = 2_000
const CAPTURE_MAX_ATTEMPTS = 3
const CAPTURE_RETRY_DELAY_MS = 25

export type AcpLaunchedCli = AcpFreshnessTarget & {
  readonly initialStamp: string | null
  readonly baselineStatus: 'captured' | 'unknown'
  confirmedOutdated: boolean
  updateEpoch: number
}

export type AcpCaptureCliFreshness = (
  launch: AcpLaunchFreshnessInput,
  signal?: AbortSignal
) => Promise<AcpLaunchedCli | undefined>

/** Captures a pre-spawn CLI baseline and releases launch resources if aborted before spawn. */
export async function capturePreSpawn(
  input: { captureCliFreshness?: AcpCaptureCliFreshness; acquire: { signal?: AbortSignal } },
  spawning: AcpLaunchFreshnessInput & { release?: () => Promise<void> },
  cwd: string,
  closedBeforeSpawn: () => void
): Promise<AcpLaunchedCli | undefined> {
  if (!spawning.spec.restartOnCliUpgrade || !input.captureCliFreshness) {
    return undefined
  }
  try {
    const captured = await input.captureCliFreshness({ ...spawning, cwd }, input.acquire.signal)
    closedBeforeSpawn()
    return captured
  } catch (error) {
    await spawning.release?.().catch(() => undefined)
    throw error
  }
}

/** Tracks launched ACP binary stamps without spawning CLI version subprocesses. */
export class AcpCliFreshnessTracker {
  private readonly stampCache = new BoundedMap<
    string,
    { value: string; expiresAt: number; seq: number }
  >({ maxEntries: 128 })
  private readonly inFlight = new Map<string, Promise<string | null>>()
  private readonly activeBypassTokens = new Map<string, Set<object>>()
  private readonly now: () => number
  private readonly readExecutableStamp: typeof agentExecutableStamp
  private readonly readTimeoutMs: number
  private readonly captureTimeoutMs: number
  private readonly captureMaxAttempts: number
  private readonly captureRetryDelayMs: number
  private readonly logger?: StructuredAgentSessionLogger
  private unsubscribeUpdates: (() => void) | null = null
  private epoch = 0
  private cacheGeneration = 0
  private seq = 0

  constructor(
    private readonly agent: string,
    options: {
      now?: () => number
      readStamp?: typeof agentExecutableStamp
      readTimeoutMs?: number
      captureTimeoutMs?: number
      captureMaxAttempts?: number
      captureRetryDelayMs?: number
      logger?: StructuredAgentSessionLogger
      subscribeUpdates?: typeof onAgentCliUpdateFinished
    } = {}
  ) {
    this.now = options.now ?? Date.now
    this.readExecutableStamp = options.readStamp ?? agentExecutableStamp
    this.readTimeoutMs = options.readTimeoutMs ?? STAMP_READ_TIMEOUT_MS
    this.captureTimeoutMs = options.captureTimeoutMs ?? this.readTimeoutMs
    this.captureMaxAttempts = Math.max(1, options.captureMaxAttempts ?? CAPTURE_MAX_ATTEMPTS)
    this.captureRetryDelayMs = Math.max(0, options.captureRetryDelayMs ?? CAPTURE_RETRY_DELAY_MS)
    this.logger = options.logger
      ? neverThrowingStructuredAgentSessionLogger(options.logger)
      : undefined
    const subscribe = options.subscribeUpdates ?? onAgentCliUpdateFinished
    this.unsubscribeUpdates = subscribe((updatedAgent) => {
      if (updatedAgent === this.agent) {
        this.noteCliUpdateFinished()
      }
    })
  }

  noteCliUpdateFinished(): void {
    this.epoch += 1
    this.clearStampCache()
  }

  dispose(): void {
    this.unsubscribeUpdates?.()
    this.unsubscribeUpdates = null
    this.clearStampCache()
  }

  /** Samples the on-disk executable stamp right before spawn without populating the read cache. */
  async captureLaunched(
    launch: AcpLaunchFreshnessInput,
    signal?: AbortSignal
  ): Promise<AcpLaunchedCli> {
    throwIfSignalAborted(signal)
    const updateEpoch = this.epoch
    const target = acpFreshnessTarget(launch)
    let initialStamp: string | null = null
    if (target.command) {
      initialStamp = await captureExecutableStampWithRetry({
        agent: this.agent,
        target,
        readExecutableStamp: this.readExecutableStamp,
        now: this.now,
        timeoutMs: this.captureTimeoutMs,
        maxAttempts: this.captureMaxAttempts,
        retryDelayMs: this.captureRetryDelayMs,
        logger: this.logger,
        signal
      })
      this.invalidateCacheKey(acpStampCacheKey(target))
    }
    return {
      ...target,
      initialStamp,
      baselineStatus: initialStamp === null ? 'unknown' : 'captured',
      confirmedOutdated: false,
      updateEpoch
    }
  }

  async isOutdated(launched: AcpLaunchedCli): Promise<boolean> {
    if (launched.confirmedOutdated) {
      return true
    }
    if (launched.baselineStatus === 'unknown' || launched.initialStamp === null) {
      launched.updateEpoch = this.epoch
      return false
    }
    const updatePending = this.epoch > launched.updateEpoch
    const currentStamp = await this.readStamp(launched, updatePending)
    if (currentStamp === null) {
      return false
    }
    if (currentStamp !== launched.initialStamp) {
      launched.confirmedOutdated = true
      return true
    }
    if (updatePending) {
      launched.updateEpoch = this.epoch
    }
    return false
  }

  private clearStampCache(): void {
    this.cacheGeneration += 1
    this.stampCache.clear()
    this.inFlight.clear()
    this.activeBypassTokens.clear()
  }

  private invalidateCacheKey(cacheKey: string): void {
    this.stampCache.delete(cacheKey)
    this.inFlight.delete(cacheKey)
    this.activeBypassTokens.delete(cacheKey)
  }

  private readExecutableStampBounded(target: AcpFreshnessTarget): Promise<string | null> {
    return readExecutableStampOnce(this.readExecutableStamp, target, this.readTimeoutMs).then(
      (outcome) => (outcome.kind === 'stamp' ? outcome.value : null)
    )
  }

  private readStamp(target: AcpFreshnessTarget, bypass = false): Promise<string | null> {
    if (!target.command) {
      return Promise.resolve(null)
    }
    const cacheKey = acpStampCacheKey(target)
    if (!bypass) {
      const cached = this.stampCache.get(cacheKey)
      if (cached && this.now() < cached.expiresAt) {
        return Promise.resolve(cached.value)
      }
      const existing = this.inFlight.get(cacheKey)
      if (existing) {
        return existing
      }
    }
    const generation = this.cacheGeneration
    const seq = ++this.seq
    const bypassToken = bypass ? {} : null
    if (bypassToken) {
      let tokens = this.activeBypassTokens.get(cacheKey)
      if (!tokens) {
        tokens = new Set()
        this.activeBypassTokens.set(cacheKey, tokens)
      }
      tokens.add(bypassToken)
    }
    const pending: Promise<string | null> = this.readExecutableStampBounded(target)
      .then((value) => {
        const stillValid = bypassToken
          ? this.activeBypassTokens.get(cacheKey)?.has(bypassToken) === true
          : this.inFlight.get(cacheKey) === pending
        if (
          value !== null &&
          this.cacheGeneration === generation &&
          stillValid &&
          (this.stampCache.get(cacheKey)?.seq ?? 0) < seq
        ) {
          this.stampCache.set(cacheKey, {
            value,
            expiresAt: this.now() + STAMP_CACHE_TTL_MS,
            seq
          })
        }
        return value
      })
      .finally(() => {
        if (bypassToken) {
          const tokens = this.activeBypassTokens.get(cacheKey)
          if (tokens) {
            tokens.delete(bypassToken)
            if (tokens.size === 0) {
              this.activeBypassTokens.delete(cacheKey)
            }
          }
        } else if (this.inFlight.get(cacheKey) === pending) {
          this.inFlight.delete(cacheKey)
        }
      })
    if (!bypass) {
      this.inFlight.set(cacheKey, pending)
    }
    return pending
  }
}
