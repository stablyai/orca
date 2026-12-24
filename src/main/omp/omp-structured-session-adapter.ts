import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { AcpStructuredLaunch } from '../acp/launch/acp-launch-invocation'
import { AcpStructuredSessionAdapter } from '../acp/session/acp-structured-session-adapter'
import type { AcpStructuredSessionAdapterDeps } from '../acp/session/acp-structured-session-adapter-deps'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { sealSharedToolProcessChild } from '../runtime/agent-session/environment/structured-session-child-env'
import { resolveProviderChildEnv } from '../provider-process/provider-process-launch'
import { ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  createStructuredAgentSessionLogger,
  neverThrowingStructuredAgentSessionLogger,
  type StructuredAgentSessionLogger
} from '../native-chat/agent-session-wire/host/structured-agent-session-logger'

export class OmpStructuredSessionAdapter extends AcpStructuredSessionAdapter {
  private readonly readLaunch: AcpStructuredSessionAdapterDeps['readLaunch']
  private readonly resetLogger: StructuredAgentSessionLogger

  constructor(deps: AcpStructuredSessionAdapterDeps) {
    super(deps)
    this.readLaunch = deps.readLaunch
    this.resetLogger = neverThrowingStructuredAgentSessionLogger(
      deps.logger ?? createStructuredAgentSessionLogger()
    )
  }

  async resetSessionContext(record: AgentSessionRecord): Promise<void> {
    const handle = record.providerHandleChain.at(-1)!.handle
    const launch = await this.readLaunch({
      sessionId: record.sessionId,
      workspaceId: record.location.workspaceId,
      hostId: record.location.executionHostId,
      agent: 'omp',
      providerHandle: handle
    })
    try {
      await clearOmpSessionContext(launch, handle.nativeId, this.resetLogger)
    } finally {
      await launch.release?.()
    }
  }
}

/** OMP 19.8 exposes resetSessionContext through RPC, not ACP session/prompt. */
async function clearOmpSessionContext(
  launch: Pick<AcpStructuredLaunch, 'command' | 'prefixArgs' | 'cwd' | 'env' | 'envToDelete'>,
  sessionId: string,
  logger: StructuredAgentSessionLogger
): Promise<void> {
  const sealed = sealSharedToolProcessChild(launch.env, [
    ...launch.envToDelete,
    ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV
  ])
  const child = spawn(
    launch.command,
    [
      ...launch.prefixArgs,
      '--mode',
      'rpc',
      '--session',
      sessionId,
      '--no-extensions',
      '--no-skills',
      '--no-ui'
    ],
    {
      cwd: launch.cwd,
      env: resolveProviderChildEnv(sealed, {}),
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
      timeout: 30_000,
      killSignal: 'SIGKILL'
    }
  )
  const lines = createInterface({ input: child.stdout })
  let processError: Error | undefined
  child.on('error', (error) => {
    processError = error
  })
  const { promise: closed, resolve } = Promise.withResolvers<void>()
  child.once('close', () => resolve())
  child.stdin.on('error', () => child.kill('SIGKILL'))
  const exchange = async () => {
    child.stdin.write('{"id":"state","type":"get_state"}\n')
    let verified = false
    for await (const line of lines) {
      const reply = JSON.parse(line)
      if (reply.type !== 'response') {
        continue
      }
      // A missing session can open a fresh one. Never clear it or report that as success.
      if (
        !verified &&
        reply.id === 'state' &&
        reply.success &&
        reply.data?.sessionId === sessionId &&
        reply.data.sessionFile
      ) {
        verified = true
        child.stdin.write('{"id":"clear","type":"clear_context"}\n')
      } else if (
        verified &&
        reply.id === 'clear' &&
        reply.success &&
        reply.command === 'clear_context'
      ) {
        child.stdin.end()
        return
      } else {
        throw new Error('OMP could not reset the selected session.')
      }
    }
    throw processError ?? new Error('OMP stopped before confirming the context reset.')
  }
  try {
    await exchange()
    await closed
    if (child.exitCode !== 0 || processError) {
      logger.warn('OMP exited abnormally after acknowledging the context reset', {
        scope: 'omp-context-reset',
        exitCode: child.exitCode,
        signal: child.signalCode,
        error: processError
      })
    }
  } finally {
    lines.close()
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL')
    }
    await closed
  }
}
