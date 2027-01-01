import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type {
  ClaudeStreamJsonConnection,
  ClaudeStreamJsonConnectionHandlers
} from '../../claude-stream-json-connection'
import { claudeUnwrittenUserMessageError } from '../../sdk-transport/claude-agent-sdk-user-message-queue'
import { ClaudeStructuredSessionAdapter } from '../claude-structured-session-adapter'
import type { ClaudeLateDispatchOutcome } from '../claude-structured-dispatch-state'
import { CLAUDE_STRUCTURED_BASE_OPTIONS } from '../launch/claude-structured-launch-resolution'

const SESSION = '00000000-0000-4000-8000-00000000c1a1'

const root = { session_id: SESSION, parent_tool_use_id: null }

export function openClaudeSessionHarness(options?: {
  holdInterrupt?: boolean
  interrupt?: () => Promise<undefined>
  onSettled?: (settlement: { sessionId: string } & ClaudeLateDispatchOutcome) => void
}) {
  let handlers: ClaudeStreamJsonConnectionHandlers = {}
  const sent: Record<string, unknown>[] = []
  const writes: { identity: AgentJournalItemIdentity; body: AgentJournalItemBody }[] = []
  const itemsById = new Map<string, AgentJournalRenderItem>()
  const heldChanges: string[][] = []
  const moved: string[] = []
  let failingWrite: (() => void) | undefined
  const lateSettlements: ({ sessionId: string } & ClaudeLateDispatchOutcome)[] = []

  const sink: StructuredAgentSessionEventSink = {
    appendItem: (identity, body, options) => {
      writes.push({ identity, body })
      const itemId = agentJournalItemKey(identity)
      const previous = itemsById.get(itemId)
      itemsById.set(itemId, {
        itemId,
        sequence: previous?.sequence ?? writes.length,
        revision: (previous?.revision ?? 0) + 1,
        observedAt: options.observedAt ?? tick,
        turnScope: previous?.turnScope ?? options.turnScope,
        body
      })
    },
    appendTombstone: () => {},
    publish: () => {}
  }

  let tick = 10_000
  const adapter = new ClaudeStructuredSessionAdapter({
    now: () => tick,
    onHeldSendsChanged: ({ sessionId }) => {
      heldChanges.push([...(adapter.heldSends(sessionId) ?? [])])
    },
    onDispatchSettledLate: (settlement) => {
      lateSettlements.push(settlement)
      options?.onSettled?.(settlement)
    },
    resolveLaunch: async () => ({
      pathToClaudeCodeExecutable: '/usr/local/bin/claude',
      options: { ...CLAUDE_STRUCTURED_BASE_OPTIONS, sessionId: SESSION },
      cwd: '/tmp/claude-steer-handoff',
      claudeConfigDir: '/tmp/claude-steer-handoff-config',
      providerSessionId: SESSION,
      resumeLeafUuid: null,
      resumesTranscript: false,
      cliFlag: async () => 'supported',
      continuesChain: false
    }),
    openConnection: async (_launch, connectionHandlers) => {
      handlers = connectionHandlers ?? {}
      const connection: ClaudeStreamJsonConnection = {
        pid: 4242,
        spawned: Promise.resolve(),
        closed: false,
        exitVerdict: { root: 'live', tree: 'live' },
        send: async (message, beforeDispatch) => {
          if (beforeDispatch) {
            await beforeDispatch()
          }
          if (failingWrite) {
            failingWrite()
            failingWrite = undefined
            throw claudeUnwrittenUserMessageError(new Error('closed'))
          }
          sent.push(message)
        },
        close: async () => true,
        interrupt: () =>
          options?.holdInterrupt
            ? new Promise(() => {})
            : (options?.interrupt?.() ?? Promise.resolve(undefined)),
        cancelAsyncMessage: async () => false,
        setModel: async () => {},
        setPermissionMode: async () => {},
        applyFlagSettings: async () => {},
        stopTask: async () => {},
        backgroundTask: async (toolUseId) => {
          moved.push(toolUseId)
          return true
        },
        supportedModels: async () => [],
        mcpServerStatus: async () => [],
        initializationResult: async () => ({
          commands: [],
          output_style: 'default',
          available_output_styles: ['default'],
          models: [],
          account: {}
        }),
        getSettings: async () => ({}),
        getContextUsage: async () => ({
          categories: [],
          totalTokens: 0,
          maxTokens: 200_000,
          rawMaxTokens: 200_000,
          percentage: 0,
          model: 'claude-haiku-4-5-20251001',
          isAutoCompactEnabled: true,
          memoryFiles: [],
          mcpTools: [],
          agents: []
        }),
        renameSession: async () => {}
      }
      return connection
    }
  })

  const emit = (at: number, message: Record<string, unknown>) => {
    tick = at
    handlers.onMessage?.({ ...root, ...message })
  }

  const startSession = async () => {
    await adapter.acquire({
      identity: {
        sessionId: 'chat-1',
        workspaceId: 'workspace-1',
        hostId: 'local',
        agent: 'claude',
        providerHandle: null
      },
      fence: 1,
      spawnToken: 'spawn-1',
      events: sink
    })
  }

  const askToRun = (toolUseID: string) =>
    handlers.canUseTool?.(
      'Bash',
      { command: 'cat log' },
      {
        signal: new AbortController().signal,
        toolUseID,
        requestId: `ask-${toolUseID}`
      }
    )

  return {
    adapter,
    askToRun,
    sent,
    emit,
    startSession,
    writes,
    itemsById,
    lateSettlements,
    heldChanges,
    moved,
    /** `during` runs before the write fails. */
    failNextWrite: (during: () => void) => {
      failingWrite = during
    }
  }
}
