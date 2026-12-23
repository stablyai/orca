import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { BLIND_REVIEW_INSTRUCTIONS } from '../../../../shared/rpc-contract/agent-blind-review-params'
import { overlayEnvironmentVariables } from '../../../../shared/shell/launch/environment-overlay'
import { openCodexAppServerConnection } from '../../../codex/app-server/codex-app-server-connection'
import type {
  CodexAppServerConnection,
  CodexAppServerConnectionHandlers
} from '../../../codex/app-server/codex-app-server-connection-types'
import { resolveCodexStructuredInvocation } from '../../../codex/structured/launch/codex-structured-launch-resolution'
import { CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS } from '../../../codex-cli/codex-read-only-app-server-args'
import { isProviderRecord } from '../../../provider-process/provider-json-record'
import { reviewEnvironment, reviewHostEnvironment } from './review-environment'
import type { ReviewLaunch } from './run-native-review'

export async function resolveCodexReviewProgram(
  launch: Pick<ReviewLaunch, 'deps' | 'environment' | 'cwd' | 'home' | 'signal'>
) {
  const { deps, environment, signal, cwd, home } = launch
  const program = await resolveCodexStructuredInvocation({
    signal,
    resolveCommand: deps.resolveCodexCommand,
    resolveWorkingDirectory: () => cwd,
    resolveEnvironment: async () =>
      overlayEnvironmentVariables(
        await reviewHostEnvironment(launch),
        deps.resolveAgentLaunchEnv?.('codex'),
        process.platform
      ),
    refreshEnvironmentAfterMiss: environment.refreshAfterMissingProgram
  })
  // Custom prefix arguments can select profiles, add instructions or resume a chat.
  if (program.prefixArgs.length || !program.environment) {
    throw new Error('Unexpected Codex launch options.')
  }
  const env = { ...reviewEnvironment('codex', program.environment, cwd), CODEX_HOME: home }
  return { command: program.command, env }
}

export async function reviewWithCodex(launch: ReviewLaunch): Promise<string> {
  const { command, env } = await resolveCodexReviewProgram(launch)
  launch.signal.throwIfAborted()
  return runIsolatedTurn(launch, async (handlers) =>
    openCodexAppServerConnection(
      {
        command,
        cwd: launch.cwd,
        env,
        // The app-server launcher overlays process.env by default.
        envToDelete: Object.keys(process.env).filter((key) => !Object.hasOwn(env, key)),
        args: ['-c', 'project_root_markers=[]', ...CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS]
      },
      handlers
    )
  )
}

type ReviewServer = Pick<CodexAppServerConnection, 'request' | 'close' | 'closeResult'>

// One dedicated child, one new ephemeral thread and exactly one turn. Only the
// turn is allowed to carry the handoff, after the server has proved isolation.
export async function runIsolatedTurn(
  {
    model,
    effort,
    signal,
    cwd,
    content
  }: Pick<ReviewLaunch, 'model' | 'effort' | 'signal' | 'cwd' | 'content'>,
  open: (handlers: CodexAppServerConnectionHandlers) => Promise<ReviewServer>
): Promise<string> {
  const failed = new AbortController()
  const stop = () => failed.abort()
  const active = AbortSignal.any([signal, failed.signal])
  const completed = Promise.withResolvers<string>()
  let threadId: string | undefined
  let turnId: string | undefined
  let report: string | undefined
  const server = await open({
    onServerRequest: stop,
    onUnhandledFrame: stop,
    onClose: stop,
    onNotification(method, params) {
      if (method === 'error' || method === 'model/rerouted') {
        stop()
        return
      }
      if (method !== 'item/completed' && method !== 'item/started' && method !== 'turn/completed') {
        return
      }
      if (!threadId || !isProviderRecord(params) || params.threadId !== threadId) {
        stop()
        return
      }
      if (method === 'turn/completed') {
        const turn = params.turn
        if (
          !report ||
          !isProviderRecord(turn) ||
          turn.id !== turnId ||
          turn.status !== 'completed' ||
          turn.error != null
        ) {
          stop()
          return
        }
        completed.resolve(report)
        return
      }
      // A reply and its notifications can arrive in a single stdout chunk.
      turnId ??= typeof params.turnId === 'string' ? params.turnId : undefined
      const item = params.item
      if (!turnId || turnId !== params.turnId || !isProviderRecord(item)) {
        stop()
        return
      }
      if (item.type === 'userMessage' || item.type === 'reasoning') {
        return
      }
      if (item.type !== 'agentMessage') {
        stop()
        return
      }
      if (method === 'item/completed' && item.phase !== 'commentary') {
        if (
          item.phase !== 'final_answer' ||
          report !== undefined ||
          typeof item.text !== 'string'
        ) {
          stop()
          return
        }
        report = item.text
      }
    }
  })
  let text: string
  try {
    active.throwIfAborted()
    const start = await waitForPromiseWithSignal(
      server.request('thread/start', {
        cwd,
        model,
        ...(effort ? { config: { model_reasoning_effort: effort } } : {}),
        allowProviderModelFallback: false,
        ephemeral: true,
        isolatedDynamicTools: true,
        environments: [],
        dynamicTools: [],
        baseInstructions: BLIND_REVIEW_INSTRUCTIONS,
        developerInstructions: 'Use only the supplied JSON packet as evidence.',
        approvalPolicy: 'never',
        sandbox: 'read-only'
      }),
      active
    )
    if (
      !isProviderRecord(start) ||
      start.isolatedDynamicTools !== true ||
      start.model !== model ||
      (effort && start.reasoningEffort !== effort) ||
      !isProviderRecord(start.thread) ||
      start.thread.ephemeral !== true ||
      typeof start.thread.id !== 'string' ||
      !start.thread.id
    ) {
      throw new Error('Codex did not confirm an isolated thread.')
    }
    threadId = start.thread.id
    active.throwIfAborted()
    const reply = await waitForPromiseWithSignal(
      server.request('turn/start', {
        threadId,
        effort,
        input: [{ type: 'text', text: content }]
      }),
      active
    )
    if (
      !isProviderRecord(reply) ||
      !isProviderRecord(reply.turn) ||
      typeof reply.turn.id !== 'string' ||
      !reply.turn.id ||
      (turnId && turnId !== reply.turn.id)
    ) {
      throw new Error('Unexpected Codex turn.')
    }
    turnId = reply.turn.id
    text = await waitForPromiseWithSignal(completed.promise, active)
    active.throwIfAborted()
  } finally {
    await server.close()
  }
  const closed = server.closeResult
  if (closed?.root !== 'exited' || closed.tree !== 'exited') {
    throw new Error('Could not confirm Codex shutdown.')
  }
  return text
}
