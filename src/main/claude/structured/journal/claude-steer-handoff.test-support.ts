import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type {
  ClaudeStreamJsonConnection,
  ClaudeStreamJsonConnectionHandlers
} from '../../claude-stream-json-connection'
import type { ClaudeKeptAgentConnection } from '../../relay/claude-kept-agent-connection'
import { CLAUDE_RELAY_KEEP, feedClaudeKeptModeLines } from '../../relay/claude-relay-kept-mode'
import type { RelayedProviderChild } from '../../../provider-relay/relayed-provider-child'
import type { ClaudeUnansweredSend } from '../../subagents/claude-subagent-journaled-identities'
import { claudeUnwrittenUserMessageError } from '../../sdk-transport/claude-agent-sdk-user-message-queue'
import { ClaudeStructuredSessionAdapter } from '../claude-structured-session-adapter'
import type { ClaudeLateDispatchOutcome } from '../claude-structured-dispatch-state'
import { CLAUDE_STRUCTURED_BASE_OPTIONS } from '../launch/claude-structured-launch-resolution'

const SESSION = '00000000-0000-4000-8000-00000000c1a1'

const root = { session_id: SESSION, parent_tool_use_id: null }

type KeptClaudeHarnessState = {
  items: AgentJournalRenderItem[]
  submissions: Pick<AgentJournalSubmission, 'clientMessageId' | 'dispatchState'>[]
  unansweredSends: ClaudeUnansweredSend[]
  /** Claude's latest init, confirmed before the restart and kept by the daemon. */
  initLine?: string
}

export const keptInit = (...capabilities: string[]) =>
  JSON.stringify({ type: 'system', subtype: 'init', capabilities })

function keptRelayChild(initLine: string | undefined): RelayedProviderChild {
  const kept = initLine === undefined ? [] : [{ name: `l:${CLAUDE_RELAY_KEEP.lines[0]}`, seq: 1 }]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader uses only attachResult and kept.
  return {
    attachResult: { kept },
    kept: { lines: new Map(kept.map(({ seq }) => [seq, initLine])), drop: () => {} }
  } as unknown as RelayedProviderChild
}

export function openClaudeSessionHarness(options?: {
  holdInterrupt?: boolean
  interrupt?: () => Promise<undefined>
  refusesMove?: boolean
  onSettled?: (settlement: { sessionId: string } & ClaudeLateDispatchOutcome) => void
  kept?: KeptClaudeHarnessState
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
    publish: () => {},
    ...(options?.kept
      ? {
          journalSnapshot: () => ({
            canonicalByToolUse: [],
            attemptByAgent: [],
            parents: [],
            backgrounds: [],
            subagents: [],
            unansweredSends: options.kept!.unansweredSends,
            threadGoal: { goal: null, row: null }
          }),
          journalHistory: () =>
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: kept open only calls reads.historyOrigin and reads.generation.
            ({
              reads: {
                historyOrigin: async () => null,
                generation: async () => options.kept
              }
            }) as never
        }
      : {})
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
      const connection: ClaudeStreamJsonConnection | ClaudeKeptAgentConnection = {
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
          if (options?.refusesMove) {
            throw new Error('background tasks are disabled')
          }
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
        renameSession: async () => {},
        ...(options?.kept
          ? {
              kept: {
                releaseOutput: () => {},
                taskIds: [],
                endedTaskIds: [],
                workCarried: true,
                ...feedClaudeKeptModeLines(keptRelayChild(options.kept.initLine), undefined),
                sparesTasks: true,
                launchOutgrown: false
              }
            }
          : {})
      }
      return connection
    }
  })

  const emit = (at: number, message: Record<string, unknown>) => {
    tick = at
    handlers.onMessage?.({ ...root, ...message })
  }

  const startSession = async () => {
    const acquired = await adapter.acquire({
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
    if (options?.kept) {
      await adapter.open({
        sessionId: 'chat-1',
        fence: 1,
        signal: new AbortController().signal,
        acquisitionGeneration: acquired.acquisitionGeneration!
      })
    }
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
