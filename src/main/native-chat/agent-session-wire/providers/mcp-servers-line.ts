import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalPlainStatusItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '#shared/agent-session/journal/agent-session-journal-turn-scope'
import {
  countMcpServers,
  MCP_SERVERS_FRAME_KIND,
  MCP_SERVERS_PRESENTATION,
  mcpServersBroken,
  mcpServersText
} from '#shared/native-chat/transcript/notices/mcp-servers-notice'
import { journalPayload } from '../../agent-session-journal/item-lifecycle/journal-payload-bounds'
import type { StructuredAgentSessionEventSink } from '../journal-ingress/structured-agent-session-event-sink'
import { estimateStructuredAgentSessionItemBytes } from '../journal-ingress/structured-agent-session-event-sink-estimate'

/** One per chat, so the line shows once and later changes update it where it stands. */
const IDENTITY: AgentJournalItemIdentity = {
  provider: 'orca',
  clientMessageId: 'mcp-servers-line'
}

type Server = Parameters<typeof countMcpServers>[0][number]

export class McpServersLine {
  private pending: string | undefined
  private written: string | undefined

  constructor(
    private readonly sink: StructuredAgentSessionEventSink,
    private readonly provider: string
  ) {}

  report(servers: readonly Server[]): void {
    // While one still connects, "all connected" is not known yet.
    const counts = countMcpServers(servers)
    if (mcpServersBroken(counts) || !servers.some((server) => server.status === 'pending')) {
      this.pending = JSON.stringify(counts)
    }
  }

  /** The first line waits for an open turn, so a chat nobody has used yet stays empty; between
   *  turns only a line already there changes. */
  flush(turnScope: AgentJournalTurnScope, turnOpen: boolean): void {
    const frame = this.pending
    if (frame === undefined || frame === this.written) {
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
    if (mcpServersBroken(counts) && turnOpen) {
      this.sink.appendItem(IDENTITY, body, { turnScope })
      this.sink.publish()
    } else {
      this.sink.tryReviseResolvedItemAndPublish?.(
        estimateStructuredAgentSessionItemBytes(IDENTITY, body),
        { kind: 'literal-if-present', identity: IDENTITY, body },
        { turnScope }
      )
    }
    if (turnOpen) {
      this.written = frame
    }
  }
}
