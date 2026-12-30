import { isPlainRecord } from '#shared/validation/plain-record'
import type { McpServersLine } from '../../../native-chat/agent-session-wire/providers/mcp-servers-line'

const STARTUP_STATUS_METHOD = 'mcpServer/startupStatus/updated'
const STATUSES: Readonly<Record<string, string>> = {
  starting: 'pending',
  ready: 'connected',
  failed: 'failed'
}
/** Codex reports a signed-out server as failed; only its sentence says why. */
const SIGNED_OUT = /\bis not logged in\b|\bcodex mcp login\b/

/** Codex reports each MCP server's start on its own. */
export class CodexMcpStartupStatuses {
  private readonly servers = new Map<string, string>()

  constructor(private readonly line: McpServersLine) {}

  /** Whether this frame changed what is known. */
  observe(method: string, params: unknown): boolean {
    if (method !== STARTUP_STATUS_METHOD || !isPlainRecord(params)) {
      return false
    }
    const status = typeof params.status === 'string' ? STATUSES[params.status] : undefined
    if (typeof params.name !== 'string' || !status) {
      return false
    }
    const signedOut =
      status === 'failed' && typeof params.error === 'string' && SIGNED_OUT.test(params.error)
    this.servers.set(params.name, signedOut ? 'needs-auth' : status)
    this.line.report(Array.from(this.servers, ([name, state]) => ({ name, status: state })))
    return true
  }
}
