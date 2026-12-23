import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import type { AcpStructuredLaunch } from '../acp/launch/acp-launch-invocation'
import { AcpStructuredSessionAdapter } from '../acp/session/acp-structured-session-adapter'
import type { AcpStructuredSessionAdapterDeps } from '../acp/session/acp-structured-session-adapter-deps'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'

export class OmpStructuredSessionAdapter extends AcpStructuredSessionAdapter {
  private readonly readLaunch: AcpStructuredSessionAdapterDeps['readLaunch']

  constructor(deps: AcpStructuredSessionAdapterDeps) {
    super(deps)
    this.readLaunch = deps.readLaunch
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
      await clearOmpSessionContext(launch, handle.nativeId)
    } finally {
      await launch.release?.()
    }
  }
}

/** OMP 19.8 exposes resetSessionContext through RPC, not ACP session/prompt. */
async function clearOmpSessionContext(
  launch: Pick<AcpStructuredLaunch, 'command' | 'prefixArgs' | 'cwd' | 'env'>,
  sessionId: string
): Promise<void> {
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
      env: launch.env,
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
      timeout: 30_000,
      killSignal: 'SIGKILL'
    }
  )
  const lines = createInterface({ input: child.stdout })
  const closed = once(child, 'close')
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
    throw new Error('OMP stopped before confirming the context reset.')
  }
  try {
    const [[code]] = await Promise.all([closed, exchange()])
    if (code !== 0) {
      throw new Error('OMP did not exit cleanly after clearing context.')
    }
  } finally {
    lines.close()
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL')
    }
  }
}
