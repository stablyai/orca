import { homedir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'
import { parseCliVersion } from '#shared/app-lifecycle/identity/app-version'
import { BoundedMap } from '#shared/collections/bounded-map'
import { onAgentCliUpdateFinished } from '../../agent-cli-update/agent-cli-update-events'
import { agentExecutableStamp } from '../../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'
import { resolveProviderChildEnv } from '../../provider-process/provider-process-launch'
import { inheritWindowsDiscoveryPath } from '../../pty/environment/windows-app-path'
import type { InitializeResponse } from '../generated/acp-protocol.generated'
import { acpCliStampDigest, splitCliStampNote, withCliStampNote } from './acp-cli-stamp-note'
import { acpSearchPath } from './acp-launch-command'
import type { AcpStructuredLaunch } from './acp-launch-invocation'

export { acpCliStampDigest, splitCliStampNote, withCliStampNote }

const STAMP_CACHE_TTL_MS = 500

export type AcpCliFreshnessSnapshot = { readonly updateEpoch: number }

export type AcpLaunchedCli = {
  readonly agent: string
  readonly command: string
  readonly prefixArgs: readonly string[]
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
  readonly scopeKey: string
  readonly initialStamp: string | null
  readonly launchVersion: string | null
  readonly reattached: boolean
  readonly relayId?: string
  agentVersion: string | null
  confirmedOutdated: boolean
  updateEpoch: number
}

export type AcpLaunchFreshnessInput = Pick<
  AcpStructuredLaunch,
  'spec' | 'command' | 'prefixArgs' | 'cwd' | 'env' | 'envToDelete' | 'version'
>

const resolveAcpCommandPath = (command: string, cwd?: string): string =>
  command && /[\\/]/.test(command) ? resolve(cwd ?? '', command) : command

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

/** Tracks launched ACP binary stamps without ever spawning CLI version subprocesses. */
export class AcpCliFreshnessTracker {
  private readonly stampCache = new BoundedMap<
    string,
    { value: string; expiresAt: number; seq: number }
  >({ maxEntries: 128 })
  private readonly inFlight = new Map<string, Promise<string | null>>()
  private readonly retiredRelays = new BoundedMap<string, string>({ maxEntries: 64 })
  private readonly now: () => number
  private readonly readExecutableStamp: typeof agentExecutableStamp
  private unsubscribeUpdates: (() => void) | null = null
  private epoch = 0
  private cacheGeneration = 0
  private seq = 0

  constructor(
    private readonly agent: string,
    options: {
      now?: () => number
      readStamp?: typeof agentExecutableStamp
      subscribeUpdates?: typeof onAgentCliUpdateFinished
    } = {}
  ) {
    this.now = options.now ?? Date.now
    this.readExecutableStamp = options.readStamp ?? agentExecutableStamp
    const subscribe = options.subscribeUpdates ?? onAgentCliUpdateFinished
    this.unsubscribeUpdates = subscribe((updatedAgent) => {
      if (updatedAgent === this.agent) {
        this.noteCliUpdateFinished()
      }
    })
  }

  snapshot = (): AcpCliFreshnessSnapshot => ({ updateEpoch: this.epoch })

  noteCliUpdateFinished(): void {
    this.epoch += 1
    this.clearStampCache()
  }

  noteRelayRetired(sessionId: string, relayId: string | undefined): void {
    if (relayId) {
      this.retiredRelays.set(sessionId, relayId)
    }
  }

  dispose(): void {
    this.unsubscribeUpdates?.()
    this.unsubscribeUpdates = null
    this.clearStampCache()
    this.retiredRelays.clear()
  }

  /** Samples the on-disk executable digest right before spawning without populating the read cache. */
  async readLaunchStamp(launch: AcpLaunchFreshnessInput): Promise<string | null> {
    const target = acpFreshnessTarget(launch)
    if (!target.command) {
      return null
    }
    const raw = await this.readExecutableStamp(target).catch(() => null)
    return raw === null ? null : acpCliStampDigest(raw)
  }

  async captureLaunched(
    launch: AcpLaunchFreshnessInput,
    options: {
      sessionId?: string
      reattached?: boolean
      relayId?: string
      snapshot?: AcpCliFreshnessSnapshot
      initialStamp?: string | null
    } = {}
  ): Promise<AcpLaunchedCli> {
    const updateEpoch = options.snapshot?.updateEpoch ?? this.epoch
    const target = acpFreshnessTarget(launch)
    const rawReattached = options.reattached === true
    // Reopen landing back on the exact relay we just tried to retire must not loop.
    const stuckSameRelay =
      rawReattached &&
      !!options.sessionId &&
      !!options.relayId &&
      this.retiredRelays.get(options.sessionId) === options.relayId
    if (options.sessionId && !stuckSameRelay) {
      this.retiredRelays.delete(options.sessionId)
    }
    // Inherit the spawn-time / persisted stamp when supplied; otherwise bypass cache and sample disk.
    const initialStamp =
      !stuckSameRelay && options.initialStamp !== undefined
        ? options.initialStamp
        : await this.readStamp(target, true)
    return {
      agent: launch.spec.agent,
      ...target,
      initialStamp,
      launchVersion: parseCliVersion(launch.version) ?? null,
      reattached: rawReattached && !stuckSameRelay,
      ...(options.relayId ? { relayId: options.relayId } : {}),
      agentVersion: null,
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
  }

  private readStamp(
    target: Pick<AcpLaunchedCli, 'command' | 'prefixArgs' | 'cwd' | 'env' | 'scopeKey'>,
    bypass = false
  ): Promise<string | null> {
    if (!target.command) {
      return Promise.resolve(null)
    }
    const bare = !/[\\/]/.test(target.command)
    const cwdKey =
      bare || !isAbsolute(target.command) || target.prefixArgs.some((arg) => !isAbsolute(arg))
        ? target.cwd
        : ''
    const pathKey = bare ? (target.env.PATH ?? target.env.Path ?? '') : ''
    const cacheKey = JSON.stringify([target.scopeKey, cwdKey, pathKey])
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
    const pending = this.readExecutableStamp(target)
      .then((raw) => (raw === null ? null : acpCliStampDigest(raw)))
      .catch(() => null)
      .then((value) => {
        if (
          value !== null &&
          this.cacheGeneration === generation &&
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
        if (this.inFlight.get(cacheKey) === pending) {
          this.inFlight.delete(cacheKey)
        }
      })
    if (!bypass) {
      this.inFlight.set(cacheKey, pending)
    }
    return pending
  }
}

export function captureAcpChildCliFreshness(
  tracker: AcpCliFreshnessTracker | undefined,
  launch: AcpLaunchFreshnessInput,
  sessionId: string,
  reattached: boolean,
  relayId: string | undefined,
  snapshot: AcpCliFreshnessSnapshot | undefined,
  initialStamp?: string | null
): Promise<AcpLaunchedCli | undefined> {
  if (!tracker) {
    return Promise.resolve(undefined)
  }
  return tracker
    .captureLaunched(launch, {
      sessionId,
      reattached,
      relayId,
      snapshot,
      ...(initialStamp !== undefined ? { initialStamp } : {})
    })
    .catch(() => undefined)
}

export function observeAcpLaunchedCliInitialize(
  launched: AcpLaunchedCli | undefined,
  initialized: Pick<InitializeResponse, 'agentInfo'>
): void {
  if (!launched) {
    return
  }
  const rawVersion = initialized.agentInfo?.version
  const parsed = parseCliVersion(rawVersion)
  launched.agentVersion =
    parsed ?? (typeof rawVersion === 'string' && rawVersion.trim() ? rawVersion.trim() : null)
  if (
    launched.reattached &&
    parsed !== null &&
    launched.launchVersion !== null &&
    parsed !== launched.launchVersion
  ) {
    launched.confirmedOutdated = true
  }
}
