import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { spawnProcess } from '@orca/process-host'
import type { McpServerConnection } from '#shared/mcp-servers/mcp-servers'
import { HttpBridge, type Connect } from '../../main/mcp-servers/agent-files/mcp-http-bridge'
import { waitForShutdown } from '../../main/mcp-servers/agent-files/mcp-http-bridge-protocol'
import { serveOnDemand } from '../../main/mcp-servers/agent-files/on-demand-bridge'
import { ChildStdioMcpTransport } from '../../main/mcp-servers/shared-process/child-stdio-mcp-transport'
import { prepareMcpCommandLaunch } from './mcp-command-launch'

export async function runOnDemandBridge(
  first: Extract<McpServerConnection, { on: true }>,
  connect: Connect,
  cwd: string,
  acpApproval: boolean
): Promise<number> {
  const mode = first.onDemand
  if (!mode) {
    throw new Error('Expected an on-demand server.')
  }
  const mayUse = async (): Promise<boolean> => {
    const live = await connect()
    return live.on && live.onDemand?.revision === mode.revision
  }
  const agent = new StdioServerTransport(process.stdin, process.stdout, {
    maxBufferSize: 64 * 1024 * 1024
  })
  const ended = waitForShutdown()
  if ('url' in first) {
    const [local, remote] = InMemoryTransport.createLinkedPair()
    const http = new HttpBridge(remote, first, connect)
    const stopped = Promise.withResolvers<void>()
    const running = http.run(stopped.promise)
    try {
      await serveOnDemand(
        agent,
        local,
        mode.name,
        mayUse,
        Promise.race([ended, running]),
        acpApproval
      )
    } finally {
      stopped.resolve()
      await running
    }
    return 0
  }

  const launch = prepareMcpCommandLaunch(first, cwd)
  const child = spawnProcess({ ...launch, cwd, stdio: 'pipe' })
  child.stderr.pipe(process.stderr, { end: false })
  const exited = new Promise<void>((resolve, reject) => {
    child.once('close', () => resolve())
    child.once('error', reject)
  })
  try {
    await serveOnDemand(
      agent,
      new ChildStdioMcpTransport(child),
      mode.name,
      mayUse,
      Promise.race([ended, exited]),
      acpApproval
    )
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM')
      const timer = setTimeout(() => child.kill('SIGKILL'), 2_000)
      timer.unref()
      await exited.finally(() => clearTimeout(timer))
    }
  }
  return child.exitCode ?? 0
}
