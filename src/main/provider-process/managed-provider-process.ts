import * as childState from './provider-child'
import { readProviderDetachedJobs, type ProviderDetachedJobs } from './provider-detached-jobs'
import { ProviderStderrTail, STDERR_TAIL_MAX_CHARS } from './provider-stderr-tail'
import { DirectProviderChild } from './direct-provider-child'
import { providerWriterExitObserved } from './provider-writer-exit-proof'
import { registerAgentProcess } from '../memory/agent-process-registry'
import { noteRuntimeReleaseUser } from '../node-runtime/managed-runtime-release-users'
import { spawnProviderProcess, type ProviderProcessSpawner } from './provider-process-spawn'
import { RetryableProcessExitProof } from '@orca/process-host/retryable-process-exit-proof'
import type { ProviderProcessLaunch } from './provider-process-launch'
import { processEnvWithoutAgentSession } from '../../shared/agent-launch/startup/parent-agent-session-env'
import * as supervisor from './provider-process-supervisor'
import * as teardown from './provider-process-teardown'
import type { DescendantTreeVerdict } from '../pty/process-retirement/pty-descendant-exit-verification'
import { providerSpawnAbsence, type ProviderSpawnAbsence } from './provider-executable-missing'
import type { ProviderRelayFailure } from '../daemon/protocol/daemon-provider-relay-protocol'
import * as closing from './provider-process-close'

export { STDERR_TAIL_MAX_CHARS }

export type ProviderRelayStopReason =
  | ProviderRelayFailure
  | 'idle-stopped'
  | 'cap-stopped'
  | 'closed'

export type ProviderProcessExit = {
  code: number | null
  signal: NodeJS.Signals | null
  processless: boolean
  /** Root absence is known independently of the missing CLI wait status. */
  outcomeLost?: true
  /** The CLI's native owner ended without reporting it, as when both are killed from outside Orca. */
  ownerLost?: true
  /** State of the CLI's input pipe when a real exit status arrived, or if watcher loss ended it. */
  inputAtExit?: childState.ProviderInputAtExit
  /** Why the terminal daemon stopped a relayed agent itself; absent for the agent's own exit. */
  relayStop?: ProviderRelayStopReason
}

type ManagedProviderProcessOptions = {
  site: string
  /** Defaults to the root-only policy; only a provider with its own reaper overrides it. */
  policy?: (supervised: boolean) => closing.ProviderProcessClosePolicy
  spawnImpl?: ProviderProcessSpawner
  /** False keeps the launch in this app even where the agent host is available. */
  allowHost?: boolean
  /** False starts the owner without the installed systemd scope. */
  useOwnerScope?: boolean
  /** Native owner path for a host without the app's resources (the terminal daemon). */
  ownerExecutable?: string
  platform?: NodeJS.Platform
  inheritedEnv?: NodeJS.ProcessEnv
  /** Defaults to accepting root exit or delivered writer termination without descendant proof. */
  acceptClose?: (result: closing.ProviderProcessCloseResult) => boolean
  /** Defaults to `session`; a one-shot's stdin end completes its request instead of stopping it. */
  lifetime?: supervisor.ProviderSupervisorLifetime
  onOutput?: () => void
  /** Each stderr line, `cut` past `stderrLineMaxChars`; true withholds it from the tail. */
  onStderrLine?: (line: string, cut: boolean) => boolean
  /** Classification prefix cap; independent of the retained stderr tail size. */
  stderrLineMaxChars?: number
}

export type ManagedProviderProcess = {
  child: childState.ProviderChild
  supervised: boolean
  /** The spawn failed before a process existed: absence is proven, but no exit was observed. */
  readonly processless: boolean
  /** `exited` proves absence, including processless spawn or group cleanup with lost outcome. */
  readonly rootVerdict: DescendantTreeVerdict
  /** A real CLI exit status was observed; absence or a processless spawn is not an outcome. */
  readonly rootExitObserved: boolean
  /** Retained close evidence on this handle; a late root event keeps its earlier diagnostic. */
  readonly lastCloseResult: closing.ProviderProcessCloseResult | null
  /** First exit observation, including processless spawn failure; null before either is observed. */
  readonly exitStatus: ProviderProcessExit | null
  readonly exitPromise: Promise<void>
  /** Direct or supervisor-reported ENOENT for the provider executable. */
  readonly executableMissing: boolean
  /** What that ENOENT proves absent; the working folder, not the CLI, when the cwd is gone. */
  readonly spawnAbsence: ProviderSpawnAbsence | null
  /** The last 8 KiB of stderr, which the managed process drains so the child never blocks on it. */
  stderrTail(): string
  /** Stops stderr capture after retirement while leaving an inherited pipe open and draining. */
  detachStderr?: () => void
  /** Jobs the agent's tools left running on their own, which a close would end. */
  detachedJobs?: () => Promise<ProviderDetachedJobs>
  onExit(listener: (exit: ProviderProcessExit) => void): void
  terminateTree(): Promise<teardown.ProviderProcessTeardownVerdict>
  /** A close joining one already in flight shares that close's grace. */
  close(
    tree?: closing.ProviderProcessTree,
    options?: closing.ProviderProcessCloseOptions
  ): Promise<closing.ProviderProcessCloseResult>
  /** Writer retirement can finish while explicitly stricter tree cleanup remains retryable. */
  closeWriter(
    tree: closing.ProviderProcessTree,
    options?: closing.ProviderProcessCloseOptions
  ): Promise<closing.ProviderProcessCloseResult>
}

export function spawnManagedProviderProcess(
  launch: ProviderProcessLaunch,
  options: ManagedProviderProcessOptions
): ManagedProviderProcess {
  return manageProviderProcess(launch, options, providerSpawnAbsence)
}

/** Callers that need only pipes and teardown do not probe the filesystem for spawn diagnostics. */
export function spawnManagedProviderTransport(
  launch: ProviderProcessLaunch,
  options: ManagedProviderProcessOptions
): Pick<ManagedProviderProcess, 'child' | 'close'> {
  const { child, close } = manageProviderProcess(launch, options)
  return { child, close }
}

function manageProviderProcess(
  launch: ProviderProcessLaunch,
  options: ManagedProviderProcessOptions,
  classifySpawnFailure?: typeof providerSpawnAbsence
): ManagedProviderProcess {
  const platform = options.platform ?? process.platform
  const closePolicy = options.policy ?? closing.rootOnlyProviderClosePolicy
  const spec = supervisor.createProviderSpawnSpec(
    launch,
    options.inheritedEnv ?? processEnvWithoutAgentSession(platform),
    platform,
    {
      // Owner death must request the same close as an explicit provider close.
      closeRequest: closePolicy(true).signalSupervisorOnClose
        ? 'stdin-end-and-sigterm'
        : 'stdin-end',
      ...(options.lifetime ? { lifetime: options.lifetime } : {}),
      ...(options.ownerExecutable ? { ownerExecutable: options.ownerExecutable } : {})
    }
  )
  const policy = closePolicy(spec.supervised)
  if (spec.supervised && !(policy.gracefulExitMs >= supervisor.PROVIDER_SUPERVISOR_MAX_STOP_MS)) {
    throw new RangeError(
      `Supervised provider graceful exit must wait at least ${supervisor.PROVIDER_SUPERVISOR_MAX_STOP_MS} ms; received ${policy.gracefulExitMs} ms`
    )
  }
  const child = spawnProviderProcess(
    spec,
    options.spawnImpl,
    options.allowHost,
    options.useOwnerScope
  )
  const listeners = new Set<(exit: ProviderProcessExit) => void>()
  let observed: ProviderProcessExit | null = null
  let spawnFailed = false
  let spawnError: unknown = null
  let lastCloseResult: closing.ProviderProcessCloseResult | null = null
  const exitProof = new RetryableProcessExitProof(
    options.acceptClose ?? closing.acceptProviderWriterClose
  )
  let stderrDetached = false
  const stderr = new ProviderStderrTail(child, options)
  const { promise: exitPromise, resolve: resolveExit } = Promise.withResolvers<void>()
  // Once the process exits or its pipes close, its pid can name another process.
  let releaseAgentMemory: (() => void) | null = null
  let agentMemoryRetired = false
  const retireAgentMemory = (): void => {
    agentMemoryRetired = true
    releaseAgentMemory?.()
    releaseAgentMemory = null
  }
  const onChildExit = (code: number | null, signal: NodeJS.Signals | null): void =>
    observeExit({
      code,
      signal,
      processless: false,
      // Only a native owner loses an outcome; Orca never signals it, and it ignores TERM, INT and HUP.
      ...(child.outcomeLost ? { outcomeLost: true, ownerLost: true } : {}),
      ...(child.inputAtExit ? { inputAtExit: child.inputAtExit } : {})
    })
  const onChildError = (error: unknown): void => {
    spawnFailed ||= child.pid === undefined
    spawnError ??= error
  }
  const onChildClose = (code: number | null, signal: NodeJS.Signals | null): void => {
    retireAgentMemory()
    if (spawnFailed && child.pid === undefined) {
      observeExit({ code, signal, processless: true })
    }
  }
  const releaseChildErrorListener = (): void => {
    child.off('error', onChildError)
    child.off('error', childState.ignoreProviderTransportError)
    child.on('error', childState.ignoreProviderTransportError)
  }
  const observeExit = (exit: ProviderProcessExit): void => {
    if (observed) {
      return
    }
    observed = exit
    child.off('exit', onChildExit).off('close', onChildClose)
    if (stderrDetached) {
      releaseChildErrorListener()
    }
    retireAgentMemory()
    resolveExit()
    listeners.forEach((listener) => listener(exit))
    listeners.clear()
  }
  const detachStderr = (): void => {
    if (stderrDetached) {
      return
    }
    stderrDetached = true
    stderr.detach()
    if (observed) {
      releaseChildErrorListener()
    }
  }
  child.on('exit', onChildExit).on('error', onChildError).on('close', onChildClose)
  // Hosted launches publish their pid only once the agent host starts them.
  void childState.awaitProviderChildSpawn(child).then(() => {
    // A chat running Orca's copy holds that release until it exits.
    void noteRuntimeReleaseUser([spec.command, ...spec.args], child.pid)
    if (child.pid !== undefined && !agentMemoryRetired && !child.numericIdentityRetired) {
      // A directly spawned owner keeps its pid until reaped, so its tree (what it still holds after the
      // CLI exits) counts until then. Otherwise, once the leader exits or its outcome is lost, its pid
      // can be reused while cleanup still runs.
      releaseAgentMemory = registerAgentProcess(
        (child instanceof DirectProviderChild ? child.raw.pid : undefined) ?? child.pid,
        child.pid,
        () =>
          (child instanceof DirectProviderChild
            ? childState.directOwnerUnreaped(child.raw)
            : undefined) ??
          (child.leaderExited !== true && child.numericIdentityRetired !== true)
      )
    }
  })
  const rootVerdict = (): DescendantTreeVerdict =>
    observed ? 'exited' : child.pid === undefined ? 'unverifiable' : 'live'
  // Settled once a failure exists, so the cwd is stat'd at most once and only on failure.
  let absence: ProviderSpawnAbsence | null | undefined
  const spawnAbsence = (): ProviderSpawnAbsence | null => {
    if (absence !== undefined) {
      return absence
    }
    if (spawnError && classifySpawnFailure) {
      absence = classifySpawnFailure(spawnError, launch.command, launch.cwd)
      return absence
    }
    return null
  }
  const terminateTree = (): Promise<teardown.ProviderProcessTeardownVerdict> =>
    teardown.terminateProviderProcessTree(child, {
      site: options.site,
      platform,
      supervised: spec.supervised
    })

  const knownWriterClose = (
    tree?: closing.ProviderProcessTree
  ): closing.ProviderProcessCloseResult | null => {
    if (!lastCloseResult?.killDelivered && tree?.killDelivered) {
      lastCloseResult = { root: rootVerdict(), tree: tree.treeVerdict, killDelivered: true }
    }
    return lastCloseResult?.killDelivered ? lastCloseResult : null
  }

  const close = (
    tree?: closing.ProviderProcessTree,
    closeOptions?: closing.ProviderProcessCloseOptions
  ): Promise<closing.ProviderProcessCloseResult> =>
    exitProof.run(async () => {
      const known = knownWriterClose(tree)
      if (known && !options.acceptClose) {
        return known
      }
      if (observed && !tree) {
        const result: closing.ProviderProcessCloseResult = { root: 'exited', tree: null }
        lastCloseResult ??= result
        return result
      }
      const result = await closing.closeProviderProcess({
        child,
        exitPromise,
        rootVerdict,
        supervised: spec.supervised,
        policy,
        tree,
        terminateTree,
        ...(closeOptions?.grace === 'brief'
          ? { briefGraceMs: supervisor.PROVIDER_BRIEF_SIGTERM_GRACE_MS }
          : {})
      })
      if (result.root !== 'exited' && (await providerWriterExitObserved(child, platform))) {
        observeExit({ code: null, signal: null, processless: false, outcomeLost: true })
      }
      lastCloseResult = {
        ...result,
        root: rootVerdict(),
        ...(lastCloseResult?.killDelivered || tree?.killDelivered ? { killDelivered: true } : {})
      }
      return lastCloseResult
    })

  return {
    child,
    supervised: spec.supervised,
    exitPromise,
    get exitStatus() {
      return observed
    },
    get processless() {
      return observed?.processless ?? false
    },
    get rootVerdict() {
      return rootVerdict()
    },
    get rootExitObserved() {
      return observed !== null && !observed.processless && !observed.outcomeLost
    },
    get executableMissing() {
      return spawnAbsence() === 'executable'
    },
    get spawnAbsence() {
      return spawnAbsence()
    },
    stderrTail: () => stderr.read(),
    detachStderr,
    detachedJobs: () => readProviderDetachedJobs(child.pid, spec.program),
    get lastCloseResult() {
      return lastCloseResult
    },
    onExit(listener) {
      if (observed) {
        listener(observed)
      } else {
        listeners.add(listener)
      }
    },
    terminateTree,
    close,
    closeWriter(tree, closeOptions) {
      const known = knownWriterClose(tree)
      return known ? Promise.resolve(known) : close(tree, closeOptions)
    }
  }
}
