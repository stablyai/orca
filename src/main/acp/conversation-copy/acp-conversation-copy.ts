import { agentConversationCopyRefusal } from '../../native-chat/conversation-adoption/agent-conversation-copy-error'
import type { StructuredAgentSessionConversationCopyInput } from '../../native-chat/agent-session-wire/providers/structured-agent-session-conversation-copy-input'
import { readOpenCodeForkCoverageViaWorker } from '../../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-worker-spawn'
import type { NativeCopyCoverage } from '../../native-chat/agent-session-journal/context-epochs/journal-history-origin'
import { observeAcpForkSupport } from '../capabilities/acp-fork-support'
import { normalizeAgentProviderSession } from '../../../shared/agent-session/lifecycle/agent-session-resume'
import { OpenCodeCopyServerRouteError } from '../../../shared/agent-launch/startup/opencode-launch-command'
import {
  agentSessionAccountHomesEqual,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { createPausableDeadline } from '../../provider-process/provider-child'
import type { AiVaultConversationCopy } from '../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import { resolveSessionFilePath } from '../../native-chat/session-file-resolver'
import { resolveOmpSessionsDir } from '../../ai-vault/scanners/omp/omp-session-root'
import { AcpRpcError } from '../transport/acp-errors'
import { acpSpawnWindowKey } from '../launch/acp-launch-gate'
import { acpReleaseWithChild } from '../launch/acp-structured-launch-preparation'
import { acpAgentName } from '../session/acp-structured-agent-definitions'
import { acpConnectionProtocolOptions } from '../launch/acp-client-info'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import { checkAcpLaunchVersion } from '../launch/acp-launch-version'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { AgentCliInstallationError } from '../../native-chat/agent-launch/agent-cli-installation-error'
import { acpProcessCwd } from '../launch/acp-launch-invocation'
import type { AcpStructuredLaunch } from '../launch/acp-structured-launch-resolution'

class AcpCopyAccountMismatchError extends Error {
  constructor() {
    super('Select the account this chat uses before opening its copy in a CLI.')
  }
}

export const ACP_CONVERSATION_COPY_TIMEOUT_MS = 60_000

export async function copyAcpConversation(
  deps: Pick<
    AcpStructuredSessionAdapterDeps,
    'spec' | 'readLaunch' | 'resolveLaunchArgs' | 'connect' | 'logger' | 'dataDirectory'
  >,
  input: Pick<
    StructuredAgentSessionConversationCopyInput,
    'identity' | 'targetSessionId' | 'providerSessionId' | 'accountHome' | 'checkpoint'
  >,
  options: {
    timeoutMs?: number
    signal?: AbortSignal
    track: (connection: AcpStructuredConnection) => void
  }
): Promise<AiVaultConversationCopy & { coverage?: NativeCopyCoverage }> {
  const name = acpAgentName(deps.spec.agent)
  const deadline = createPausableDeadline(
    options.timeoutMs ?? ACP_CONVERSATION_COPY_TIMEOUT_MS,
    () => new DOMException('The operation was aborted due to timeout', 'TimeoutError')
  )
  const signal = options.signal
    ? AbortSignal.any([deadline.signal, options.signal])
    : deadline.signal
  let connection: AcpStructuredConnection | null = null
  let copySlot:
    | Awaited<ReturnType<NonNullable<AcpStructuredSessionAdapterDeps['spec']['prepareCopyStore']>>>
    | undefined
  let result: AiVaultConversationCopy
  let launchEnv: Record<string, string>
  let release: (() => Promise<void>) | undefined
  let releaseSpawnWindow: (() => void) | undefined
  const releaseWindow = (): void => {
    const fn = releaseSpawnWindow
    releaseSpawnWindow = undefined
    fn?.()
  }
  let completed = false
  let closeProven = true
  let connectionExited = false
  let deferCleanup = false
  try {
    try {
      releaseSpawnWindow = await deps.spec.launchGate?.enterSpawnWindow(
        acpSpawnWindowKey(input.accountHome),
        signal
      )
      signal.throwIfAborted()
      deps.spec.assertCopyLaunchArgs?.(
        await waitForPromiseWithSignal(Promise.resolve(deps.resolveLaunchArgs?.() ?? []), signal)
      )
      signal.throwIfAborted()
      const reading = deps.readLaunch(input.identity)
      // An abort leaves the read running; whatever it then writes is released when it lands.
      reading.then(
        (late) => {
          if (signal.aborted) {
            void late.release?.().catch(() => undefined)
          }
        },
        () => undefined
      )
      const launch = await waitForPromiseWithSignal(reading, signal)
      launchEnv = launch.env
      release = launch.release
      signal.throwIfAborted()
      deps.spec.assertCopyLaunchArgs?.([], launch.prefixArgs)
      // The read skips the version check while the source chat's agent is kept, which can change
      // under it; the copy runs its own agent, so it always checks.
      const version = await assertCopyCliVersion(deps.spec, launch, signal)
      signal.throwIfAborted()
      await assertCopyAccountSelected(deps, input.accountHome, launch.env, signal)
      signal.throwIfAborted()
      const processCwd = await waitForPromiseWithSignal(acpProcessCwd(launch), signal)
      signal.throwIfAborted()
      copySlot = await launch.spec.prepareCopyStore?.({
        version,
        envToDelete: launch.envToDelete,
        dataDirectory: deps.dataDirectory,
        sourceSessionId: input.identity.sessionId,
        targetSessionId: input.targetSessionId,
        providerSessionId: input.providerSessionId,
        accountHome: input.accountHome,
        env: launch.env,
        antigravityChatAuth: launch.antigravityChatAuth,
        assertCurrent: () => signal.throwIfAborted()
      })
      signal.throwIfAborted()
      const connectRelease = release
      release = undefined
      connection = acpReleaseWithChild(deps.connect, connectRelease)(
        {
          command: launch.command,
          args: copySlot ? [...launch.args, ...copySlot.args] : launch.args,
          cwd: processCwd,
          env: copySlot?.env ? { ...launch.env, ...copySlot.env } : launch.env,
          envToDelete: launch.envToDelete
        },
        acpConnectionProtocolOptions(launch.spec)
      )
      connection.onExit(() => {
        connectionExited = true
        if (deferCleanup) {
          deferCleanup = false
          void (copySlot?.cleanup().catch(() => undefined) ?? Promise.resolve()).finally(
            releaseWindow
          )
        } else if (!copySlot) {
          releaseWindow()
        }
      })
      options.track(connection)
      deadline.hold(connection)
      const sessionId = await waitForPromiseWithSignal(
        forkAdvertised(connection, input.providerSessionId, launch.cwd, deps.spec.agent),
        signal
      )
      await assertCopyAccountSelected(deps, input.accountHome, launch.env, signal)
      const providerSession = normalizeAgentProviderSession({ key: 'session_id', id: sessionId })
      if (!providerSession || providerSession.id !== sessionId) {
        throw new Error('The agent returned an invalid copied conversation identity.')
      }
      if (sessionId === input.providerSessionId) {
        throw new Error('The agent returned the original conversation instead of a copy.')
      }
      if (copySlot) {
        const closing = connection
        connection = null
        if (!(await closing.close().catch(() => false))) {
          closeProven = false
          deps.logger?.warn('ACP conversation copy child exit is unproven; retained for cleanup', {
            scope: 'acp-conversation-copy',
            sessionId: input.identity.sessionId
          })
          throw new Error('Could not stop the copy process before finalizing the conversation.')
        }
        await copySlot.finalize(sessionId)
      }
      const filePath =
        deps.spec.agent === 'omp'
          ? await resolveSessionFilePath(
              'omp',
              sessionId,
              {
                ompSessionsDir: resolveOmpSessionsDir({ env: launch.env })
              },
              signal
            )
          : undefined
      if (deps.spec.agent === 'omp' && !filePath) {
        throw new Error('OMP did not save the copied conversation in its pinned session directory.')
      }
      result = {
        sessionId,
        ...(filePath ? { filePath } : {})
      }
    } catch (error) {
      if (
        error instanceof AcpCopyAccountMismatchError ||
        error instanceof OpenCodeCopyServerRouteError ||
        error instanceof AgentCliInstallationError
      ) {
        throw error
      }
      throw new Error(
        error instanceof AcpRpcError && error.code === -32601
          ? `This ${name} version cannot copy a chat. Update ${name} to resume this chat in a new CLI.`
          : `${name} could not copy this chat.`,
        { cause: error }
      )
    }
    if (input.checkpoint && (deps.spec.agent === 'opencode' || deps.spec.agent === 'opencode2')) {
      try {
        const dbPath = deps.spec.transcriptImport?.conversationStore({
          accountHome: input.accountHome,
          launchEnv
        })
        if (!dbPath) {
          throw new Error('OpenCode conversation store is unavailable')
        }
        const ids = await readOpenCodeForkCoverageViaWorker(
          {
            dbPath,
            sessionId: result.sessionId,
            sourceSessionId: input.providerSessionId
          },
          signal
        )
        completed = true
        return { ...result, coverage: { unit: 'acp-user-message', ids } }
      } catch (error) {
        options.signal?.throwIfAborted()
        deps.logger?.warn('OpenCode fork coverage read failed', {
          scope: 'acp-conversation-copy',
          sessionId: result.sessionId,
          error
        })
        throw agentConversationCopyRefusal(
          'agent_session_identity_required',
          { reason: 'transcriptUnreadable' },
          `${name} could not read the copied chat. Check that its conversation store is available, then try again.`
        )
      }
    }
    completed = true
    return result
  } finally {
    deadline.dispose()
    let closed = false
    if (!connection) {
      await release?.().catch(() => undefined)
    } else {
      closed = await connection.close().catch(() => false)
      if (!closed) {
        closeProven = false
        deps.logger?.warn('ACP conversation copy child exit is unproven; retained for cleanup', {
          scope: 'acp-conversation-copy',
          sessionId: input.identity.sessionId
        })
      }
    }
    if (closeProven || connectionExited) {
      await copySlot?.cleanup().catch(() => undefined)
      if (!connection || completed || closed || connection.exited || connectionExited) {
        releaseWindow()
      }
    } else if (copySlot) {
      deferCleanup = true
    } else if (completed || closed || connection?.exited) {
      releaseWindow()
    }
  }
}

async function forkAdvertised(
  connection: AcpStructuredConnection,
  sessionId: string,
  cwd: string,
  agent: string
): Promise<string> {
  const initialized = await connection.initialize()
  observeAcpForkSupport(agent, initialized)
  const { agentCapabilities } = initialized
  if (agentCapabilities?.sessionCapabilities?.fork == null) {
    throw new AcpRpcError(-32601, 'session/fork is not advertised')
  }
  return connection.forkSession(sessionId, cwd)
}

/** Recheck the selected account at fork boundaries. */
async function assertCopyAccountSelected(
  { spec, dataDirectory }: Pick<AcpStructuredSessionAdapterDeps, 'spec' | 'dataDirectory'>,
  home: AgentSessionAccountHome,
  launchEnv: Record<string, string>,
  signal: AbortSignal
): Promise<void> {
  if ('kind' in home && home.kind === 'opencode') {
    const resolving = spec.account.resolve({ launchEnv, stateDirectory: dataDirectory })
    const selected = await waitForPromiseWithSignal(resolving, signal)
    if (!agentSessionAccountHomesEqual(home, selected)) {
      throw new AcpCopyAccountMismatchError()
    }
  }
}

/** The copy runs its own agent: a downgraded CLI is named, not left to fail mid-copy. */
async function assertCopyCliVersion(
  spec: AcpStructuredSessionAdapterDeps['spec'],
  launch: Pick<AcpStructuredLaunch, 'command' | 'prefixArgs' | 'cwd' | 'env'>,
  signal: AbortSignal
): Promise<string | undefined> {
  const { command, prefixArgs, cwd, env } = launch
  const checking = checkAcpLaunchVersion(spec, { command, prefixArgs, cwd, env }, false)
  const version = await waitForPromiseWithSignal(checking, signal)
  if (version.status === 'tooOld' && isTuiAgent(spec.agent)) {
    throw AgentCliInstallationError.tooOld(spec.agent, version)
  }
  return version.version ?? undefined
}
