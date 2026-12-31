import { conversationNameTaskPrompt } from '#shared/source-control/ai/generation/conversation-name-generation'
import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import type { StructuredAgentSessionAdapter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { ProviderAcquisitionStarts } from '../../provider-process/provider-acquisition-starts'
import { SOURCE_CONTROL_GENERATION_TIMEOUT_MS } from '../../text-generation/execution/source-control-generation-limits'
import { acpPrivateTempConnect } from '../launch/acp-private-temp'
import { resolveAcpTextTaskAskWrite } from '../launch/acp-launch-permission-modes'
import { acpTextTaskLaunch } from './acp-text-task-launch'
import { acpConnectionProtocolOptions } from '../launch/acp-client-info'
import * as policy from './acp-text-task-policy'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import { isAcpToolWork } from '../session/acp-tool-free-run'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import { grokTextTaskPreservesAccount, runGrokTextTask } from '../../grok/grok-text-task'
import { AcpWarmSidecarPool } from './acp-warm-sidecar-pool'

type TextInput = Parameters<NonNullable<StructuredAgentSessionAdapter['generateText']>>[0]
type TextTaskDeps = Pick<
  AcpStructuredSessionAdapterDeps,
  'spec' | 'textTaskLaunch' | 'connect' | 'dataDirectory' | 'logger'
>

const NAMING_CLIENT_INFO = { name: 'orca-chat-naming', version: '1' }

/** Disposable native tasks belong to the adapter so shutdown also owns uncertain closes. */
export class AcpTextTasks {
  private readonly children = new ProviderAcquisitionStarts<AcpStructuredConnection>()
  private readonly shutdown = new AbortController()
  private readonly pending = new Set<Promise<string | null>>()
  private readonly warmSidecars: AcpWarmSidecarPool

  constructor(private readonly deps: TextTaskDeps) {
    this.warmSidecars = new AcpWarmSidecarPool({
      ...deps,
      preparePrivateTempConnect: this.connectPrivateTemp
    })
  }

  private readonly connectPrivateTemp = (closedBeforeSpawn: () => void) =>
    acpPrivateTempConnect(this.deps, closedBeforeSpawn)

  generate = async (input: TextInput): Promise<string | null> => {
    if (input.purpose === 'prompt-suggestion' && this.deps.spec.agent === 'antigravity') {
      const task = this.warmSidecars.run(input)
      this.pending.add(task)
      return task.finally(() => this.pending.delete(task))
    }
    const gate = this.deps.spec.launchGate?.enter(this.shutdown.signal)
    let rootExited = Promise.resolve()
    const base = gate?.signal ?? this.shutdown.signal
    const parentSignal = input.signal ? AbortSignal.any([base, input.signal]) : base
    const task = this.run(input, parentSignal, (c) => {
      rootExited = new Promise((r) => c.onExit(() => r()))
    })
    this.pending.add(task)
    const finalized = task.finally(() => {
      this.pending.delete(task)
      gate?.leave()
    })
    return input.shouldExecute ? finalized.finally(() => rootExited) : finalized
  }

  async closeAll(): Promise<boolean> {
    this.shutdown.abort()
    const warmClosed = await this.warmSidecars.closeAll()
    await Promise.allSettled(this.pending)
    const failed = await Promise.all(
      this.children.failedSessionIds().map((id) => this.children.stopFailed(id))
    )
    return warmClosed && failed.every(Boolean)
  }

  private async run(
    input: TextInput,
    parent: AbortSignal,
    observeRoot: (connection: AcpStructuredConnection) => void
  ): Promise<string | null> {
    const { spec } = this.deps
    const taskPrompt =
      input.purpose === 'prompt-suggestion'
        ? input.prompt
        : conversationNameTaskPrompt(input.prompt)
    const namingPrompt = spec.dialect.escapeContextCommands?.(taskPrompt) ?? taskPrompt
    let deadlineAt = Date.now() + SOURCE_CONTROL_GENERATION_TIMEOUT_MS
    const deadline = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(
      () => deadline.abort(new Error('Chat naming timed out')),
      SOURCE_CONTROL_GENERATION_TIMEOUT_MS
    )
    const signal = AbortSignal.any([parent, deadline.signal])
    const stale = Symbol('stale naming task')
    const checkCurrent = (): void => {
      signal.throwIfAborted()
      if (input.shouldExecute?.() === false) {
        throw stale
      }
    }
    let connection: AcpStructuredConnection | undefined
    let cwd: string | undefined
    let release = (): void => {}
    let sessionId = ''
    let completed = false,
      headless = false,
      starting = false,
      done = false,
      disposed = false
    let unsubscribe = (): void => {}
    const dispose = async (): Promise<void> => {
      if (starting || !done || disposed || (connection && !connection.exited)) {
        return
      }
      disposed = true
      release()
      await policy.removeAcpTextTaskDir(cwd, this.deps.logger)
    }
    try {
      signal.throwIfAborted()
      const invocation = this.deps.textTaskLaunch
      if (!invocation) {
        throw new Error('Native text task launch is unavailable')
      }
      const target = await acpTextTaskLaunch(spec, input.accountHome, this.deps)
      if (!target) {
        return null
      }
      release = target.release
      const launch = await waitForPromiseWithSignal(
        target.prepare(invocation, () => signal.throwIfAborted()),
        signal
      )
      if (!launch) {
        return null
      }
      cwd = await mkdtemp(join(tmpdir(), 'orca-chat-name-'))
      if (spec.agent === 'grok') {
        cwd = await realpath(cwd)
      }
      checkCurrent()
      const failed = new AbortController()
      const taskSignal = AbortSignal.any([signal, failed.signal])
      const reject = (): never => policy.rejectAcpTextTaskWork(failed)
      const promptId = randomUUID()
      const terminal = Promise.withResolvers<{ stopReason: string }>()
      const notification = (method: string, params: unknown): void => {
        const done = policy.acpTextTaskCompletion(spec.dialect, sessionId, promptId, method, params)
        if (done) {
          terminal.resolve(done)
        }
      }
      const spawn = (connect: typeof this.deps.connect): AcpStructuredConnection => {
        connection = connect(
          {
            ...launch,
            env: policy.acpTextTaskEnv(spec.agent, launch.env),
            cwd,
            args: policy.acpTextTaskArgs(launch.spec),
            envToDelete: [...launch.envToDelete, ...policy.TASK_ENV_TO_DELETE]
          },
          {
            ...acpConnectionProtocolOptions(launch.spec, NAMING_CLIENT_INFO),
            signIn: spec.signIn,
            onPermission: (request) =>
              spec.agent === 'antigravity' ? policy.denyAcpTextTaskPermission(request) : reject(),
            onRequest: reject,
            onExtensionNotification: notification
          }
        )
        observeRoot(connection)
        this.children.retainFailed(promptId, connection)
        spec.launchGate?.retain(connection)
        connection.onExit(() => void dispose())
        return connection
      }
      const server = await waitForPromiseWithSignal(
        spec.privateTempDirectory
          ? this.connectPrivateTemp(checkCurrent).then(spawn)
          : Promise.resolve().then(() => (checkCurrent(), spawn(this.deps.connect))),
        signal
      )
      if (server.pid === undefined) {
        const remainingMs = Math.max(1, deadlineAt - Date.now())
        clearTimeout(timer)
        timer = undefined
        await waitForPromiseWithSignal(server.spawned, parent)
        deadlineAt = Date.now() + remainingMs
        timer = setTimeout(() => deadline.abort(new Error('Chat naming timed out')), remainingMs)
      }
      let output = ''
      let failureNoticed = false
      unsubscribe = server.subscribe((event) => {
        const params = event.kind === 'known' ? event.notification : event.raw
        notification('session/update', params)
        if (params.sessionId !== sessionId) {
          return
        }
        if (isAcpToolWork(params.update)) {
          failed.abort(new Error('The naming agent attempted tool work'))
        }
        const reply = policy.acpTextTaskReply(spec.dialect, event)
        failureNoticed ||= reply.failureNotice
        if (output.length + reply.text.length > 128_000) {
          failed.abort(new Error('Chat name output exceeded its limit'))
        } else {
          output += reply.text
        }
      })
      const initialized = await waitForPromiseWithSignal(server.initialize(), taskSignal)
      const authMethodId = spec.authMethod?.({
        advertised: initialized.authMethods?.map((method) => method.id) ?? [],
        env: launch.env,
        antigravityChatAuth: launch.antigravityChatAuth
      })
      if (
        spec.agent === 'grok' &&
        !input.model &&
        grokTextTaskPreservesAccount(initialized, authMethodId)
      ) {
        headless = true
        sessionId = promptId
        if (authMethodId) {
          await waitForPromiseWithSignal(server.authenticate(authMethodId), taskSignal)
        }
        checkCurrent()
        return await runGrokTextTask({
          launch: {
            ...launch,
            args: [],
            env: policy.acpTextTaskEnv(spec.agent, launch.env),
            envToDelete: [...launch.envToDelete, ...policy.TASK_ENV_TO_DELETE]
          },
          cwd,
          prompt: namingPrompt,
          sessionId,
          signal: taskSignal,
          timeoutMs: Math.max(1, deadlineAt - Date.now())
        })
      }
      starting = true
      const startOpts = {
        cwd,
        mcpServers: [],
        authMethodId,
        authMethodUnavailableMessage: spec.authMethodUnavailableMessage,
        ...(spec.agent === 'grok' ? { _meta: { yoloMode: false, autoMode: false } } : {})
      }
      const started = await waitForPromiseWithSignal(
        server
          .start(startOpts)
          .then((result) => {
            sessionId = result.sessionId
            return result
          })
          .finally(() => {
            starting = false
            void dispose()
          }),
        taskSignal
      )
      const askWrite = resolveAcpTextTaskAskWrite(spec, started.response.configOptions)
      if (askWrite) {
        await waitForPromiseWithSignal(
          server.setConfigOption(askWrite.configId, askWrite.value),
          taskSignal
        )
      }
      if (
        input.model &&
        started.response.models?.currentModelId !== input.model &&
        server.setModel
      ) {
        await waitForPromiseWithSignal(server.setModel(input.model), taskSignal)
      }
      checkCurrent()
      const response = await waitForPromiseWithSignal(
        Promise.race([
          server.prompt([{ type: 'text', text: namingPrompt }], { promptId, requestId: promptId }),
          terminal.promise
        ]),
        taskSignal
      )
      taskSignal.throwIfAborted()
      if (
        ['cancelled', 'error', 'rate_limit'].includes(response.stopReason) ||
        (failureNoticed && !output.trim())
      ) {
        throw new Error('The naming agent did not complete its reply')
      }
      completed = true
      return output
    } catch (error) {
      if (error === stale) {
        return null
      }
      throw error
    } finally {
      clearTimeout(timer)
      unsubscribe()
      deadline.abort()
      await policy.closeAcpTextTaskConnection({
        connection,
        sessionId,
        completed,
        headless,
        agent: spec.agent,
        cwd,
        logger: this.deps.logger
      })
      done = true
      await dispose()
    }
  }
}
