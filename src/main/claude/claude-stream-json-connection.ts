import { withOrcaClaudeChatEntrypoint } from '../../shared/agent-launch/startup/claude-chat-entrypoint'
import { loadClaudeAgentSdk } from './claude-agent-sdk-loader'
import { claudeStartupAnswerObservation } from './child-process/claude-startup-answer-observation'
import type { ProviderProcessSpawner } from '../provider-process/provider-process-spawn'
import type * as ClaudeAgentSdk from '@anthropic-ai/claude-agent-sdk'
import type { CanUseTool, OnUserDialog, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { spawnProcess } from '@orca/process-host'
import { buildClaudeChildProcessEnv } from './child-process/claude-child-process-environment'
import { withoutInheritedClaudeConfigDir } from './structured/launch/claude-config-dir-pin'
import { withoutRejectedClaudeApiKey } from './configuration/claude-rejected-api-key'
import {
  createClaudeControlSurface,
  type ClaudeControlSurface
} from './sdk-transport/claude-agent-sdk-control-requests'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import type { DescendantTreeVerdict } from '../pty/process-retirement/pty-descendant-exit-verification'
import { claudeChildCloseProven } from './child-process/claude-child-exit-proof-ladder'
import { createClaudeCodeProcessSpawn } from './child-process/claude-agent-sdk-process-spawn'
import {
  claudeUnwrittenUserMessageError,
  createClaudeUserMessageQueue
} from './sdk-transport/claude-agent-sdk-user-message-queue'
import type {
  ClaudeSpawnOverride,
  ClaudeStructuredSdkOptions
} from './structured/launch/claude-structured-launch-types'
import { withProviderSpawnAbsence } from '../provider-process/provider-executable-missing'
import { claudeStreamJsonExitError } from './sdk-transport/claude-stream-json-exit-error'
import { withObservedProviderExit } from '../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'
import type { ManagedProviderProcess } from '../provider-process/managed-provider-process'
import type { ProviderProcessCloseOptions } from '../provider-process/provider-process-close'
import { withLostProviderOutcome } from '../provider-process/provider-process-exit-status'
import { notifyRuntimeListeners } from '../runtime/events/runtime-listener-delivery'
import { isRecord } from '#shared/validation/record'

/** Bound output draining after proven exit so inherited pipes cannot hold close open. */
export const CLAUDE_READER_DRAIN_AFTER_EXIT_MS = 2_000

// Exit and close share one bounded drain, even when close has to retry.
function createReaderDrain(
  readerDone: Promise<void>,
  currentPause: () => Promise<void> | undefined
): () => Promise<void | false> {
  let drain: Promise<void | false> | undefined
  const wait = (): Promise<void | false> =>
    withTimeout<void | false>(readerDone, CLAUDE_READER_DRAIN_AFTER_EXIT_MS, false)
  const finish = async (): Promise<void | false> => {
    const initial = currentPause()
    const result = await wait()
    const pause = currentPause()
    // Only a new journal pause can extend the wait, and only once.
    return result === false && pause && pause !== initial ? wait() : result
  }
  return () => (drain ??= finish())
}

async function readClaudeMessages(
  session: AsyncIterable<unknown>,
  waitUntilReadable: () => Promise<void>,
  readerTimedOut: () => boolean,
  deliver: (message: Record<string, unknown>) => void
): Promise<void> {
  const iterator = session[Symbol.asyncIterator]()
  let completed = false
  try {
    for (;;) {
      await waitUntilReadable()
      if (readerTimedOut()) {
        break
      }
      const next = await iterator.next()
      if (next.done) {
        completed = true
        break
      }
      await waitUntilReadable()
      if (readerTimedOut()) {
        break
      }
      if (!isRecord(next.value)) {
        throw new Error('claude stream-json yielded a non-object message')
      }
      deliver(next.value)
    }
  } finally {
    if (!completed) {
      await iterator.return?.()
    }
  }
}

export type ClaudeStreamJsonLaunch = {
  /** Orca's resolved user CLI; the SDK falls back to a bundled binary that is not installed. */
  pathToClaudeCodeExecutable: string
  prefixArgs?: readonly string[]
  options: ClaudeStructuredSdkOptions
  cwd: string
  env?: Record<string, string>
  /** Delete these keys after merging inherited and launch env. */
  envToDelete?: readonly string[]
  /** Runs with the child's final cwd and env just before it spawns; what it returns replaces those options. */
  beforeSpawn?: (cwd: string, env: Record<string, string>) => Promise<ClaudeSpawnOverride | void>
  /** The chat whose agent runs under the terminal daemon where it can, so it outlives a restart. */
  relayChatKey?: string
  directChat?: true
}

export type ClaudeStreamJsonConnectionHandlers = {
  onMessage?: (message: Record<string, unknown>) => void
  /** Raw stdout before the SDK reads it, for state that must keep wire order with permission requests. */
  onStdout?: (chunk: Buffer | string) => void
  /** The connection is to an agent kept from before this app, ahead of any of its output; may
   *  return a raw stdout observer for the kept connection. */
  onReattach?: () => ((chunk: string) => void) | void
  /** The SDK handles request IDs, aborts and deduplication; cannot combine with permissionPromptToolName. */
  canUseTool?: CanUseTool
  /** `request_user_dialog` control; the CLI only emits kinds declared in `supportedDialogKinds`. */
  onUserDialog?: OnUserDialog
  /** An MCP server's request for input; without it the SDK declines every one. */
  onElicitation?: ClaudeAgentSdk.OnElicitation
  /** A transport/process fault; a physical root exit arrives marked observed and is followed by onExit. */
  onFault?: (error: Error) => void
  /** Report observed root exit once; expected stays true even after an unproven close attempt. */
  onExit?: (error: Error, exit?: { expected: boolean }) => void
}

/** Root proof comes from our child handle or processless settlement; tree proof is independently verified. */
export type ClaudeChildExitVerdict = {
  root: DescendantTreeVerdict
  tree: DescendantTreeVerdict
  processless?: boolean
  killDelivered?: true
  outcomeLost?: true
}

export type ClaudeStreamJsonConnection = ClaudeControlSurface & {
  readonly pid: number | undefined
  /** Settles once the CLI starts or its launch fails. */
  readonly spawned?: Promise<void>
  readonly closed: boolean
  /** Its transport failed while no close was asked for and its agent was not seen to exit. */
  readonly faulted?: boolean
  /** What the ladder has observed so far; read after a `close()` that returned false. */
  readonly exitVerdict: ClaudeChildExitVerdict
  readonly executableMissing?: boolean
  /** The settings scopes its agent was started with; absent for a kept agent. */
  readonly settingSources?: ClaudeSpawnOverride['settingSources']
  /** Handed to the terminal host at quit, where the agent keeps running. */
  readonly handedOff?: boolean
  exited?: Promise<Error>
  /** Only while a physical exit is waiting on the bounded SDK reader drain. */
  readonly drainingExit?: Promise<Error>
  startupFailure?: () => Error | undefined
  pauseReading?: () => void
  resumeReading?: () => void
  send: (message: Record<string, unknown>, beforeDispatch?: () => Promise<void>) => Promise<void>
  /** Resolves true after processless settlement, or root exit plus observed tree exit. */
  close: (options?: ProviderProcessCloseOptions) => Promise<boolean>
}

function buildClaudeExitError(
  managed: Pick<ManagedProviderProcess, 'stderrTail' | 'exitStatus' | 'spawnAbsence' | 'child'>,
  cause?: Error
): Error {
  return withLostProviderOutcome(
    withProviderSpawnAbsence(
      claudeStreamJsonExitError(managed.stderrTail(), managed.exitStatus, cause),
      managed.spawnAbsence
    ),
    managed.child
  )
}

function shouldRebuildClaudeTerminalError(
  terminalError: Error | null,
  terminalHasExitStatus: boolean,
  managed: Pick<ManagedProviderProcess, 'exitStatus'>,
  settled: boolean
): boolean {
  return !terminalError || (!terminalHasExitStatus && (managed.exitStatus !== null || settled))
}

function isClaudeKillDelivered(
  tree: { killDelivered?: boolean },
  managed: Pick<ManagedProviderProcess, 'lastCloseResult'>
): boolean {
  return Boolean(tree.killDelivered || managed.lastCloseResult?.killDelivered)
}

function startClaudeQuery(
  query: typeof ClaudeAgentSdk.query,
  request: Parameters<typeof query>[0]
): ClaudeAgentSdk.Query {
  // query() stamps the host as well as the provider, and unrelated children inherit the host env.
  const previous = process.env.CLAUDE_AGENT_SDK_VERSION
  try {
    return query(request)
  } finally {
    if (previous === undefined) {
      delete process.env.CLAUDE_AGENT_SDK_VERSION
    } else {
      process.env.CLAUDE_AGENT_SDK_VERSION = previous
    }
  }
}

export async function openClaudeStreamJsonConnection(
  launch: ClaudeStreamJsonLaunch,
  handlers: ClaudeStreamJsonConnectionHandlers = {},
  spawnImpl: ProviderProcessSpawner = spawnProcess,
  queryImpl?: typeof ClaudeAgentSdk.query
): Promise<ClaudeStreamJsonConnection> {
  const { query } = await loadClaudeAgentSdk()
  const startup = claudeStartupAnswerObservation(handlers.onStdout)
  const spawner = createClaudeCodeProcessSpawn(spawnImpl, process.platform, launch, startup.feed)
  // Always supply scrubbed env to prevent ambient auth leaks; only launch.env may pin CLAUDE_CONFIG_DIR.
  const inheritedEnv = withoutInheritedClaudeConfigDir(process.env)
  const env = await withoutRejectedClaudeApiKey(
    buildClaudeChildProcessEnv(launch.env, { inheritedEnv, envToDelete: launch.envToDelete })
  )
  const options = { ...launch.options, ...(await launch.beforeSpawn?.(launch.cwd, env)) }
  const inbox = createClaudeUserMessageQueue()
  const session = startClaudeQuery(queryImpl ?? query, {
    prompt: inbox.messages,
    options: {
      ...options,
      cwd: launch.cwd,
      env: withOrcaClaudeChatEntrypoint(env, process.platform),
      pathToClaudeCodeExecutable: launch.pathToClaudeCodeExecutable,
      spawnClaudeCodeProcess: spawner.spawn,
      ...spawner.agentEndedCanUseTool(handlers.canUseTool),
      ...spawner.agentEndedOnElicitation(handlers.onElicitation),
      ...(handlers.onUserDialog ? { onUserDialog: handlers.onUserDialog } : {})
    }
  })
  // A failed launch also fails the stand-in the SDK holds, which ends the query.
  await spawner.bound
  const managed = spawner.managed
  const child = managed?.child
  if (!child || !managed) {
    throw new Error('the claude agent SDK returned without spawning a child')
  }
  const exited = Promise.withResolvers<Error>()
  let closing = false
  let preliminaryCause: Error | undefined
  let terminalError: Error | null = null
  let terminalHasExitStatus = false
  let faultReported = false
  let exitState: 'open' | 'draining' | 'reported' | 'timed-out' = 'open'
  let closePromise: Promise<boolean> | null = null
  let readingBarrier: PromiseWithResolvers<void> | null = null
  const activeError = (): Error | undefined => terminalError ?? preliminaryCause
  const pauseReading = (): void => {
    if (closing || readingBarrier || (activeError() && exitState !== 'draining')) {
      return
    }
    readingBarrier = Promise.withResolvers<void>()
  }
  const resumeReading = (): void => {
    readingBarrier?.resolve()
    readingBarrier = null
  }
  const waitUntilReadable = (): Promise<void> => readingBarrier?.promise ?? Promise.resolve()
  const readerTimedOut = (): boolean => exitState === 'timed-out'
  const isHandedOff = (): boolean => 'handedOff' in child && child.handedOff === true
  // Share descendant evidence across close retries and fault cleanup.
  const tree = spawner.treeReaper(() => managed.rootVerdict === 'exited')

  // Observe descendants on first output to avoid startup scans while still catching natural-exit races.
  let outputObservationArmed = false
  const armTreeOnOutput = (): void => {
    if (outputObservationArmed) {
      return
    }
    outputObservationArmed = true
    void (tree.refresh?.() ?? tree.capture())
  }
  child.stderr.on('data', armTreeOnOutput)
  // The SDK may consume early stderr synchronously; its bounded tail preserves that observation.
  if (managed.stderrTail().length > 0) {
    armTreeOnOutput()
  }

  const handleUnexpectedEnd = (cause?: Error, settled = false): void => {
    if (exitState !== 'open') {
      return
    }
    preliminaryCause ??= cause
    if (shouldRebuildClaudeTerminalError(terminalError, terminalHasExitStatus, managed, settled)) {
      terminalHasExitStatus = managed.exitStatus !== null
      terminalError = buildClaudeExitError(managed, preliminaryCause)
    } else if (terminalError) {
      withLostProviderOutcome(terminalError, child)
    }
    // Drained EOF can reach the SDK before the same child's exit/close publishes its proof.
    if (child.outcomeLost && !managed.exitStatus && !settled) {
      resumeReading()
      return
    }
    const expected = closing
    const rootExited = managed.rootVerdict === 'exited' && !managed.processless
    if (rootExited) {
      exitState = 'draining'
    } else {
      resumeReading()
    }
    // One physical exit reaches both callbacks; mark it first so onFault cannot treat it as live-root.
    if (managed.rootExitObserved && !expected && !isClaudeKillDelivered(tree, managed)) {
      withObservedProviderExit(terminalError!)
    }
    const error = terminalError!
    inbox.fail(error)
    if (!expected && !faultReported) {
      faultReported = true
      notifyRuntimeListeners([handlers], (h) => h.onFault?.(error), 'Claude fault')
    }
    if (rootExited) {
      const report = (drained?: void | false): void => {
        exitState = drained === false ? 'timed-out' : 'reported'
        resumeReading()
        notifyRuntimeListeners([handlers], (h) => h.onExit?.(error, { expected }), 'Claude exit')
        exited.resolve(error)
      }
      // Exit retires the chat. The SDK can still hold its final messages behind journal backpressure.
      if (expected || isHandedOff()) {
        report()
      } else {
        void drainReader().then(report)
      }
    } else if (managed.processless || settled) {
      if (managed.processless) {
        exitState = 'reported'
      }
      exited.resolve(error)
    }
  }

  const handleTransportFailure = async (error: Error, awaitReap = true): Promise<void> => {
    preliminaryCause ??= error
    inbox.fail(error)
    // A broken pipe or child error can precede the same child's spawn failure or drained exit diagnostic.
    await withTimeout(managed.exitPromise, CLAUDE_READER_DRAIN_AFTER_EXIT_MS, undefined)
    if (!closing && managed.rootVerdict !== 'exited') {
      if (awaitReap) {
        await tree.reap()
      } else {
        void tree.reap()
      }
    }
    handleUnexpectedEnd(error, true)
  }

  const readerDone = readClaudeMessages(session, waitUntilReadable, readerTimedOut, (message) => {
    handlers.onMessage?.(message)
    spawner.handled(message)
  }).catch((error: unknown) =>
    handleTransportFailure(error instanceof Error ? error : new Error(String(error)))
  )

  const drainReader = createReaderDrain(readerDone, () => readingBarrier?.promise)

  managed.onExit(() => handleUnexpectedEnd())
  child.on('error', (error) => {
    if (managed.exitStatus !== null) {
      handleUnexpectedEnd(error)
    } else {
      void handleTransportFailure(error, false)
    }
  })
  child.on('close', () => handleUnexpectedEnd(undefined, true))
  child.stdin.on('error', (error) => {
    if (!closing) {
      void handleTransportFailure(error)
    }
  })

  const send: ClaudeStreamJsonConnection['send'] = (message, beforeDispatch) => {
    const failed = activeError()
    if (
      closing ||
      managed.rootVerdict === 'exited' ||
      failed ||
      child.stdin.destroyed ||
      !child.stdin.writable
    ) {
      return Promise.reject(
        claudeUnwrittenUserMessageError(
          failed ?? new Error('claude stream-json connection is closed')
        )
      )
    }
    startup.finish()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatch constructs the SDK user envelope after mapping every content block.
    return inbox.push(message as unknown as SDKUserMessage, beforeDispatch)
  }

  const close = (options?: ProviderProcessCloseOptions): Promise<boolean> => {
    closePromise ??= (async () => {
      closing = true
      resumeReading()
      const refresh = child.waitForClaudeRefresh?.(
        launch.directChat || launch.relayChatKey
          ? () => {
              void session.interrupt().catch(() => {})
            }
          : undefined,
        'direct'
      )
      if (refresh) {
        await refresh
      }
      // Capture before stopping: exited roots can leave reparented descendants undiscoverable.
      await (tree.refresh?.() ?? tree.capture())
      inbox.end()
      const result = await managed.closeWriter(tree, options)
      inbox.fail(new Error('claude stream-json connection closed'))
      if (!claudeChildCloseProven(result) && result.killDelivered !== true) {
        if (managed.lastCloseResult?.root === 'exited' && managed.lastCloseResult.tree === 'live') {
          console.warn('[claude-stream-json] root exited but a descendant survived the close:', {
            pid: spawner.pid
          })
        }
        closePromise = null
        return false
      }
      if (!isHandedOff() && (await drainReader()) === false) {
        console.warn('[claude-stream-json] output still open after the proven exit:', {
          pid: spawner.pid
        })
      }
      startup.finish()
      return true
    })()
    return closePromise
  }

  return {
    ...createClaudeControlSurface(session),
    startupFailure: startup.failure,
    exited: exited.promise,
    get drainingExit() {
      return exitState === 'draining' ? exited.promise : undefined
    },
    spawned: spawner.spawned,
    get pid() {
      return spawner.pid
    },
    get closed() {
      return closing || managed.rootVerdict === 'exited' || activeError() !== undefined
    },
    get faulted() {
      return activeError() !== undefined && !closing && managed.rootVerdict !== 'exited'
    },
    get executableMissing() {
      return managed.executableMissing
    },
    get handedOff() {
      return isHandedOff()
    },
    get exitVerdict() {
      const killDelivered = isClaudeKillDelivered(tree, managed)
      const outcomeLost = Boolean(managed.exitStatus?.outcomeLost || child.outcomeLost)
      return {
        root: managed.rootVerdict,
        tree: tree.treeVerdict,
        ...(killDelivered ? { killDelivered: true as const } : {}),
        ...(outcomeLost ? { outcomeLost: true as const } : {}),
        ...(managed.processless ? { processless: true } : {})
      } as const
    },
    settingSources: options.settingSources,
    pauseReading,
    resumeReading,
    send,
    close
  }
}
