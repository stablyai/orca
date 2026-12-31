import { isPlainRecord } from '#shared/validation/plain-record'
import type { McpServersLine } from '../../../native-chat/agent-session-wire/providers/mcp-servers-line'

const STARTUP_STATUS_METHOD = 'mcpServer/startupStatus/updated'
type ServerState = 'starting' | 'connected' | 'needsAuth' | 'failed'
const STATUSES: Readonly<Record<string, ServerState>> = {
  starting: 'starting',
  ready: 'connected',
  failed: 'failed'
}
/** Older Codex names a signed-out server's reason only in its sentence. */
const SIGNED_OUT = /\bis not logged in\b|\bcodex mcp login\b/

/** Codex reports each MCP server's start on its own. */
export class CodexMcpStartupStatuses {
  private readonly servers = new Map<string, ServerState>()
  private readonly counts = { starting: 0, connected: 0, needsAuth: 0, failed: 0 }

  constructor(private readonly line: McpServersLine) {}

  /** Whether this frame changed what is known. */
  observe(method: string, params: unknown): boolean {
    if (method !== STARTUP_STATUS_METHOD || !isPlainRecord(params)) {
      return false
    }
    const { name, status: reported, failureReason, error } = params
    if (typeof name !== 'string' || typeof reported !== 'string') {
      return false
    }
    const status = STATUSES[reported]
    const signedOut =
      status === 'failed' &&
      (failureReason === 'reauthenticationRequired' ||
        (!failureReason && typeof error === 'string' && SIGNED_OUT.test(error)))
    const next = signedOut ? 'needsAuth' : status
    const previous = this.servers.get(name)
    if (next === previous || (!next && reported !== 'cancelled')) {
      return false
    }
    if (previous) {
      this.counts[previous] -= 1
    }
    if (next) {
      this.counts[next] += 1
      this.servers.set(name, next)
    } else {
      this.servers.delete(name)
    }
    const { starting, ...counts } = this.counts
    this.line.reportCounts(counts, starting > 0)
    return true
  }
}
