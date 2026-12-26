import { homedir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'
import { BoundedMap } from '#shared/collections/bounded-map'
import { onAgentCliUpdateFinished } from '../../agent-cli-update/agent-cli-update-events'
import { agentExecutableStamp } from '../../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'
import { resolveProviderChildEnv } from '../../provider-process/provider-process-launch'
import { inheritWindowsDiscoveryPath } from '../../pty/environment/windows-app-path'
import { acpSearchPath } from './acp-launch-command'
import type { AcpStructuredLaunch } from './acp-launch-invocation'

const STAMP_CACHE_TTL_MS = 500
const STAMP_READ_TIMEOUT_MS = 2_000

export type AcpLaunchedCli = {
  readonly command: string
  readonly prefixArgs: readonly string[]
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
  readonly scopeKey: string
  readonly initialStamp: string | null
  confirmedOutdated: boolean
  updateEpoch: number
}

export type AcpLaunchFreshnessInput = Pick<
  AcpStructuredLaunch,
  'spec' | 'command' | 'prefixArgs' | 'cwd' | 'env' | 'envToDelete'
>

const resolveAcpCommandPath = (command: string, cwd: string): string =>
  command && /[\\/]/.test(command) ? resolve(cwd, command) : command

function acpFreshnessScopeKey(command: string, prefixArgs: readonly string[], cwd: string): string {
  const normalized = resolveAcpCommandPath(command, cwd)
  return JSON.stringify([
    process.platform === 'win32' ? normalized.toLowerCase() : normalized,
    prefixArgs
  ])
}

function acpFreshnessProbeEnv(
  launch: Pick<AcpLaunchFreshnessInput, 'spec' | 'env' | 'envToDelete'>
): NodeJS.ProcessEnv {
  const childEnv = resolveProviderChildEnv(launch, process.env)
  const homePath = childEnv.HOME ?? childEnv.USERPROFILE ?? homedir()
  const searchEnv = Object.fromEntries(
    Object.entries(childEnv).filter((entry): entry is [string, string] => entry[1] !== undefined)
  )
  inheritWindowsDiscoveryPath(launch.env, searchEnv)
  const searchPath = acpSearchPath(launch.spec, searchEnv, homePath)
  return searchPath ? { ...childEnv, PATH: searchPath } : childEnv
}

function acpFreshnessTarget(
  launch: AcpLaunchFreshnessInput
): Pick<AcpLaunchedCli, 'command' | 'prefixArgs' | 'cwd' | 'env' | 'scopeKey'> {
  const command = launch.command ?? ''
  const prefixArgs = launch.prefixArgs ? [...launch.prefixArgs] : []
  const env = acpFreshnessProbeEnv(launch)
  const scopeKey = acpFreshnessScopeKey(command, prefixArgs, launch.cwd)
  return { command, prefixArgs, cwd: launch.cwd, env, scopeKey }
}

function acpStampCacheKey(
  target: Pick<AcpLaunchedCli, 'command' | 'prefixArgs' | 'cwd' | 'env' | 'scopeKey'>
): string {
  const bare = !/[\\/]/.test(target.command)
  const cwdKey =
    bare || !isAbsolute(target.command) || target.prefixArgs.some((arg) => !isAbsolute(arg))
      ? target.cwd
      : ''
  const pathKey = bare ? (target.env.PATH ?? target.env.Path ?? '') : ''
  return JSON.stringify([target.scopeKey, cwdKey, pathKey])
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
      subscribeUpdates?: typeof onAgentCliUpdateFinished
    } = {}
  ) {
    this.now = options.now ?? Date.now
    this.readExecutableStamp = options.readStamp ?? agentExecutableStamp
    this.readTimeoutMs = options.readTimeoutMs ?? STAMP_READ_TIMEOUT_MS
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
  async captureLaunched(launch: AcpLaunchFreshnessInput): Promise<AcpLaunchedCli> {
    const updateEpoch = this.epoch
    const target = acpFreshnessTarget(launch)
    const initialStamp = target.command
      ? await this.readExecutableStamp(target).catch(() => null)
      : null
    if (target.command) {
      this.invalidateCacheKey(acpStampCacheKey(target))
    }
    return {
      ...target,
      initialStamp,
      confirmedOutdated: false,
      updateEpoch
    }
  }

  async isOutdated(launched: AcpLaunchedCli): Promise<boolean> {
    if (launched.confirmedOutdated) {
      return true
    }
    if (launched.initialStamp === null) {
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

  private readExecutableStampBounded(
    target: Pick<AcpLaunchedCli, 'command' | 'prefixArgs' | 'cwd' | 'env' | 'scopeKey'>
  ): Promise<string | null> {
    let rawRead: Promise<string | null>
    try {
      rawRead = this.readExecutableStamp(target).catch(() => null)
    } catch {
      return Promise.resolve(null)
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), this.readTimeoutMs)
      timer.unref?.()
    })
    return Promise.race([rawRead, timeout]).finally(() => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
    })
  }

  private readStamp(
    target: Pick<AcpLaunchedCli, 'command' | 'prefixArgs' | 'cwd' | 'env' | 'scopeKey'>,
    bypass = false
  ): Promise<string | null> {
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
