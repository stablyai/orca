// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { StructuredSessionBackgroundTasksView } from '../../../../../../../shared/agent-session/view/structured-session-background-tasks-view'
import type { AgentChildWorkView } from '../../../../../../../shared/agent-status/child-work/agent-status-child-work-view'
import type { AgentSessionSubscribeEvent } from '../../../../../../../shared/agent-session/agent-session-wire'
import type { NativeChatBlock } from '../../../../../../../shared/native-chat/native-chat-types'
import type { AgentJournalRenderItem } from '../../../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  createCommandDetailAuthority,
  type CommandDetailAuthority
} from '../../../../../../../shared/agent-session/view/live-read/command-detail-authority'
import {
  getOrCreateStructuredReadOwner,
  retireStructuredAgentSessionReadOwner,
  structuredReadOwnerKey
} from '../../../session/structured/read/structured-agent-session-read-owner-registry'
import { NativeChatStructuredSessionStatus } from '../NativeChatStructuredSessionStatus'

// A command row whose exact-command read answers null (no structured session store, like a
// Claude chat) still shows the launching tool call's command from journal history, as display
// text only: no Copy. The preview row keeps falling back to its description.

const hoisted = vi.hoisted(() => ({
  rpc: vi.fn<
    (target: unknown, method: string, params: unknown, options?: unknown) => Promise<unknown>
  >(),
  replyRuntime: 'runtime-a'
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: hoisted.rpc,
  callRuntimeRpcResponse: async (...args: Parameters<typeof hoisted.rpc>) => {
    const result = await hoisted.rpc(...args)
    return { id: 'r', ok: true, result, _meta: { runtimeId: hoisted.replyRuntime } }
  }
}))
vi.mock('../../../worker-approvals/native-chat-worker-approval-feed', () => ({
  useNativeChatPinnedWorkerApprovals: () => []
}))
vi.mock('./worker-dock-feed', () => ({
  useWorkerDockFeed: () => ({
    party: 'party-synthetic',
    available: true,
    rows: new Map(),
    snapshot: { identities: [] },
    loadWindow: async () => {},
    readLosses: () => 0
  })
}))

const SESSION = 'session-synthetic'
const RUNTIME = 'runtime-a'
const LOCAL: RuntimeClientTarget = { kind: 'local' }
const TUPLE = { childWorkId: 'child-1', invocationId: 'run-1', generation: 1 }
const PREVIEW = "/fixture/bin/bash -lc 'fixture-build --target sample && fixture-check …'"
/** An independent sentinel: never the preview's text. */
const COMMAND = 'sleep 120; echo done'
const DESCRIPTION = 'Wait two minutes'

const view: AgentChildWorkView = {
  id: TUPLE.childWorkId,
  providerId: 'codex-command:primary:call-1',
  kind: 'command',
  description: PREVIEW,
  state: 'working',
  membership: 'live',
  firstObservedAt: 1,
  observedAt: 1,
  stoppable: true,
  invocation: { invocationId: TUPLE.invocationId, generation: TUPLE.generation }
}

const tasks: StructuredSessionBackgroundTasksView = {
  show: true,
  isMonitoring: true,
  tasks: [],
  settledTasks: [],
  children: [view],
  supportsStop: true,
  offersStopAll: false,
  incomplete: false
}

/** Newest page first in provider order; the dialog scans tail → before. */
let pageItems: AgentJournalRenderItem[] = []

function messageItem(
  itemId: string,
  sequence: number,
  blocks: NativeChatBlock[]
): AgentJournalRenderItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; supplies only the fields this path reads
  return {
    itemId,
    sequence,
    revision: 1,
    observedAt: sequence,
    body: { kind: 'message', role: 'assistant', blocks }
  } as unknown as AgentJournalRenderItem
}

function toolCallItem(itemId: string, sequence: number, body: object): AgentJournalRenderItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; supplies only the fields this path reads
  return {
    itemId,
    sequence,
    revision: 1,
    observedAt: sequence,
    body
  } as unknown as AgentJournalRenderItem
}

const TASK_BLOCK: NativeChatBlock = {
  type: 'background-task',
  taskId: 'codex-command:primary:call-1',
  kind: 'command',
  label: DESCRIPTION,
  state: 'working',
  parentToolUseId: 'toolu_1'
}

const SHELL_CALL = {
  kind: 'tool-call',
  name: 'Bash',
  input: { command: COMMAND },
  callId: 'toolu_1',
  state: 'running'
}

function frame(fence: number): AgentSessionSubscribeEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; supplies only the fields this path reads
  return {
    type: 'batch',
    sessionId: SESSION,
    fence,
    batch: { cursor: { epoch: 'e', sequence: 2 }, items: [], removedItemIds: [], submissions: [] },
    backgroundTasks: {
      state: 'monitoring',
      children: [view],
      commandDetailsAvailable: [TUPLE]
    }
  } as AgentSessionSubscribeEvent
}

let authority: CommandDetailAuthority
let scope: { transport: object; generation: number }

function credit(): void {
  scope = { transport: {}, generation: 1 }
  authority.invalidate(scope)
  authority.seed(scope, { epoch: 'e', sequence: 2 })
  authority.observe(scope, frame(3), RUNTIME)
}

function renderStrip() {
  const view = () => (
    <TooltipProvider>
      <div data-native-chat-root="">
        <NativeChatStructuredSessionStatus
          sessionId={SESSION}
          target={LOCAL}
          paneKey="pane-synthetic"
          isVisible
          backgroundTasks={tasks}
          stop={{ stoppingTaskIds: new Set(), stoppingAll: false, onStop: vi.fn() }}
        />
      </div>
    </TooltipProvider>
  )
  const rendered = render(view())
  fireEvent.click(screen.getByRole('button', { expanded: false }))
  return { ...rendered }
}

async function openRow() {
  const row = screen
    .getAllByRole('button', { name: /fixture-build/ })
    .find((button) => !button.hasAttribute('data-worker-dock-pill'))!
  fireEvent.click(row)
  // The dialog is lazy-loaded; its first import can take longer than the default second.
  return screen.findByRole('dialog', {}, { timeout: 10_000 })
}

const commandReads = () =>
  hoisted.rpc.mock.calls.filter(([, method]) => method === 'agentSession.backgroundCommand')

beforeEach(() => {
  authority = createCommandDetailAuthority()
  getOrCreateStructuredReadOwner(
    structuredReadOwnerKey(SESSION, LOCAL),
    () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; supplies only the fields this path reads
      ({
        commandDetails: authority
      }) as never
  )
  hoisted.replyRuntime = RUNTIME
  hoisted.rpc.mockReset()
  hoisted.rpc.mockImplementation(async (_target, method) => {
    if (method === 'agentSession.backgroundCommand') {
      return { command: null }
    }
    if (method === 'agentSession.history') {
      return {
        ok: true,
        page: {
          sessionId: SESSION,
          epoch: 'e',
          direction: 'tail',
          items: pageItems,
          removedItemIds: [],
          submissions: [],
          window: {
            oldest: { epoch: 'e', sequence: 1 },
            newest: { epoch: 'e', sequence: 2 },
            nextCursor: { epoch: 'e', sequence: 2 }
          },
          hasOlder: false,
          hasNewer: false
        }
      }
    }
    return { ok: false }
  })
  pageItems = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; supplies only the fields this path reads
  ;(window as unknown as { api: unknown }).api = {
    ui: { writeClipboardText: vi.fn(async () => {}) }
  }
})
afterEach(() => {
  cleanup()
  retireStructuredAgentSessionReadOwner(SESSION, LOCAL)
})

describe('Worker Dock command dialog journal fallback', () => {
  it('a command without an exact read shows the launching tool call command, no Copy', async () => {
    pageItems = [toolCallItem('item-2', 1, SHELL_CALL), messageItem('item-1', 2, [TASK_BLOCK])]
    credit()
    renderStrip()
    const dialog = await openRow()
    await waitFor(() => expect(dialog.querySelector('pre')?.textContent).toBe(COMMAND))
    expect(screen.queryByRole('button', { name: 'Copy command' })).toBeNull()
    expect(commandReads()).toHaveLength(1)
  })

  it('a task block without a parent tool use keeps the preview', async () => {
    pageItems = [
      toolCallItem('item-2', 1, SHELL_CALL),
      messageItem('item-1', 2, [{ ...TASK_BLOCK, parentToolUseId: undefined }])
    ]
    credit()
    renderStrip()
    const dialog = await openRow()
    await act(async () => {})
    expect(dialog.querySelector('pre')?.textContent).toBe(PREVIEW)
    expect(screen.queryByRole('button', { name: 'Copy command' })).toBeNull()
  })

  it('a non-shell parent tool call never donates its input.command', async () => {
    pageItems = [
      toolCallItem('item-2', 1, {
        kind: 'tool-call',
        name: 'Write',
        input: { command: COMMAND, file_path: '/tmp/x' },
        callId: 'toolu_1',
        state: 'running'
      }),
      messageItem('item-1', 2, [TASK_BLOCK])
    ]
    credit()
    renderStrip()
    const dialog = await openRow()
    await waitFor(() => expect(dialog.querySelector('pre')?.textContent).toBe(PREVIEW))
    expect(screen.queryByRole('button', { name: 'Copy command' })).toBeNull()
  })

  it('an exact read wins over the journal text and Copy stays', async () => {
    pageItems = [toolCallItem('item-2', 1, SHELL_CALL), messageItem('item-1', 2, [TASK_BLOCK])]
    credit()
    hoisted.rpc.mockImplementation(async (_target, method) => {
      if (method === 'agentSession.backgroundCommand') {
        return { command: 'exact --command' }
      }
      if (method === 'agentSession.history') {
        return {
          ok: true,
          page: {
            sessionId: SESSION,
            epoch: 'e',
            direction: 'tail',
            items: pageItems,
            removedItemIds: [],
            submissions: [],
            window: {
              oldest: { epoch: 'e', sequence: 1 },
              newest: { epoch: 'e', sequence: 2 },
              nextCursor: { epoch: 'e', sequence: 2 }
            },
            hasOlder: false,
            hasNewer: false
          }
        }
      }
      return { ok: false }
    })
    renderStrip()
    const dialog = await openRow()
    await screen.findByRole('button', { name: 'Copy command' })
    expect(dialog.querySelector('pre')?.textContent).toBe('exact --command')
  })
})
