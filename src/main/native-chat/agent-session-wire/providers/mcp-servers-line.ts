import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalPlainStatusItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '#shared/agent-session/journal/agent-session-journal-turn-scope'
import {
  countMcpServers,
  isOwnMcpServer,
  MCP_SERVERS_FRAME_KIND,
  MCP_SERVERS_PRESENTATION,
  mcpServersBroken,
  mcpServersText,
  type McpServerCounts
} from '#shared/native-chat/transcript/notices/mcp-servers-notice'
import { journalPayload } from '../../agent-session-journal/item-lifecycle/journal-payload-bounds'
import type { StructuredAgentSessionEventSink } from '../journal-ingress/structured-agent-session-event-sink'
import { estimateStructuredAgentSessionItemBytes } from '../journal-ingress/structured-agent-session-event-sink-estimate'

/** One per chat, so the line shows once and later changes update it where it stands. */
const IDENTITY: AgentJournalItemIdentity = {
  provider: 'orca',
  clientMessageId: 'mcp-servers-line'
}

export class McpServersLine {
  /** Unset while a server still connects and none is broken. */
  private latest: string | undefined
  /** The last counts the journal took. */
  private written: string | undefined
  /** This process wrote the row; one from an earlier process may exist without it. */
  private shown = false
  /** `written` may have found no row to change, so the next open turn adds one. */
  private owed = false

  constructor(
    private readonly sink: StructuredAgentSessionEventSink,
    private readonly provider: string
  ) {}

  report(servers: readonly { name: string; status: string; source?: string | null }[]): void {
    const own = servers.filter(isOwnMcpServer)
    const starting = own.some((server) => server.status === 'pending')
    this.reportCounts(countMcpServers(own), starting)
  }

  reportCounts(counts: McpServerCounts, starting: boolean): void {
    // While one still connects, "all connected" is not known yet.
    this.latest = mcpServersBroken(counts) || !starting ? JSON.stringify(counts) : undefined
  }

  /** The first line waits for an open turn, so a chat nobody has used yet stays empty; between
   *  turns only a line already there changes. */
  flush(turnScope: AgentJournalTurnScope, turnOpen: boolean): void {
    const frame = this.latest
    if (frame === undefined || (frame === this.written && !(this.owed && turnOpen))) {
      return
    }
    const counts = JSON.parse(frame)
    const body: AgentJournalPlainStatusItem = {
      kind: 'status',
      text: mcpServersText(counts),
      presentation: MCP_SERVERS_PRESENTATION,
      providerFrame: {
        provider: this.provider,
        kind: MCP_SERVERS_FRAME_KIND,
        payload: journalPayload(frame)
      }
    }
    const broken = mcpServersBroken(counts)
    if (broken && turnOpen) {
      if (this.sink.tryAppendItem?.(IDENTITY, body, { turnScope }).accepted) {
        this.sink.publish()
        this.shown = true
        this.owed = false
        this.written = frame
      }
      return
    }
    const revised = this.sink.tryReviseResolvedItemAndPublish?.(
      estimateStructuredAgentSessionItemBytes(IDENTITY, body),
      { kind: 'literal-if-present', identity: IDENTITY, body },
      { turnScope }
    )
    if (revised?.accepted) {
      this.owed = broken && !this.shown
      this.written = frame
    }
  }
}
