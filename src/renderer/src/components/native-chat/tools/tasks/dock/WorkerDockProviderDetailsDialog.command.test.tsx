// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { StructuredSessionBackgroundTasksView } from '../../../../../../../shared/agent-session/view/structured-session-background-tasks-view'
import type { AgentChildWorkView } from '../../../../../../../shared/agent-status/child-work/agent-status-child-work-view'
import type { AgentSessionSubscribeEvent } from '../../../../../../../shared/agent-session/agent-session-wire'
import type { NativeChatBackgroundTaskBlock } from '../../../../../../../shared/native-chat/native-chat-types'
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
import type { WorkerDockRowView } from './WorkerDockRow'
import { WorkerDockProviderDetailsDialog } from './WorkerDockProviderDetailsDialog'

const hoisted = vi.hoisted(() => ({
  rpc: vi.fn<
    (target: unknown, method: string, params: unknown, options?: unknown) => Promise<unknown>
  >(),
  /** The runtime that answers the unary read; the stream credits RUNTIME. */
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
const PREVIEW =
  "/fixture/bin/bash -lc 'fixture-build --target sample && fixture-check --suite smoke …"
/** An independent provider sentinel: quotes, a newline and a tab, never the preview's text. */
const EXACT =
  'fixture-build --target sample && fixture-check --suite smoke\n  && fixture-pack "a b" \'c\'\t--end'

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

let authority: CommandDetailAuthority
let scope: { transport: object; generation: number }
const writes: string[] = []

function frame(fence: number, available = true): AgentSessionSubscribeEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; supplies only the fields this path reads
  return {
    type: 'batch',
    sessionId: SESSION,
    fence,
    batch: { cursor: { epoch: 'e', sequence: 2 }, items: [], removedItemIds: [], submissions: [] },
    backgroundTasks: {
      state: 'monitoring',
      children: [view],
      ...(available ? { commandDetailsAvailable: [TUPLE] } : {})
    }
  } as AgentSessionSubscribeEvent
}

function credit(): void {
  scope = { transport: {}, generation: 1 }
  authority.invalidate(scope)
  authority.seed(scope, { epoch: 'e', sequence: 2 })
  authority.observe(scope, frame(3), RUNTIME)
}

const pre = () => screen.getByRole('dialog').querySelector('pre')?.textContent
const commandReads = () =>
  hoisted.rpc.mock.calls.filter(([, method]) => method === 'agentSession.backgroundCommand')

/** A read the test answers later; `answer` resolves the most recent one. */
function holdReplies(): { answer: (value: unknown) => void } {
  const pending: ((value: unknown) => void)[] = []
  hoisted.rpc.mockImplementation((_target, method) =>
    method === 'agentSession.backgroundCommand'
      ? new Promise((resolve) => pending.push(resolve))
      : Promise.resolve({ ok: false })
  )
  return { answer: (value) => pending.pop()?.(value) }
}

function renderStrip() {
  let sessionId = SESSION
  let target: RuntimeClientTarget = LOCAL
  // A fresh element each time: React skips a rerender of the identical element object. The
  // wrapper is the chat pane root, as in the app.
  const view = () => (
    <TooltipProvider>
      <div data-native-chat-root="">
        <NativeChatStructuredSessionStatus
          sessionId={sessionId}
          target={target}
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
  return {
    ...rendered,
    again: () => rendered.rerender(view()),
    switchSession: (next: string) => {
      sessionId = next
      rendered.rerender(view())
    },
    switchTarget: (next: RuntimeClientTarget) => {
      target = next
      rendered.rerender(view())
    }
  }
}

async function openRow() {
  const row = screen
    .getAllByRole('button', { name: /fixture-build/ })
    .find((button) => !button.hasAttribute('data-worker-dock-pill'))!
  fireEvent.click(row)
  // The dialog is lazy-loaded; its first import can take longer than the default second.
  return screen.findByRole('dialog', {}, { timeout: 10_000 })
}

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
  hoisted.rpc.mockImplementation(async (_target, method) =>
    method === 'agentSession.backgroundCommand' ? { command: EXACT } : { ok: false }
  )
  writes.length = 0
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; supplies only the fields this path reads
  ;(window as unknown as { api: unknown }).api = {
    ui: { writeClipboardText: vi.fn(async (text: string) => void writes.push(text)) }
  }
})
afterEach(() => {
  cleanup()
  retireStructuredAgentSessionReadOwner(SESSION, LOCAL)
})

describe('Worker Dock command dialog', () => {
  it('shows the exact command with Copy, copies its bytes unchanged (no CRLF) and says Copied', async () => {
    credit()
    renderStrip()
    const dialog = await openRow()
    const copy = await screen.findByRole('button', { name: 'Copy command' })
    // Displayed text, provider sentinel and clipboard payload are compared independently.
    expect(dialog.querySelector('pre')?.textContent).toBe(EXACT)
    expect(dialog).toHaveTextContent('fixture-pack "a b"')
    expect(commandReads()).toHaveLength(1)
    expect(commandReads()[0]![2]).toEqual({
      sessionId: SESSION,
      childWorkId: TUPLE.childWorkId,
      invocation: { invocationId: TUPLE.invocationId, generation: TUPLE.generation }
    })
    fireEvent.click(copy)
    await waitFor(() => expect(writes).toEqual([EXACT]))
    expect(writes[0]).not.toContain('\r')
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument()
  })

  it('without credit shows the preview with its ellipsis, no Copy, no label and no read', async () => {
    renderStrip()
    const dialog = await openRow()
    expect(dialog.querySelector('pre')?.textContent).toBe(PREVIEW)
    expect(screen.queryByRole('button', { name: 'Copy command' })).toBeNull()
    expect(screen.queryByText(/preview/i)).toBeNull()
    expect(commandReads()).toHaveLength(0)
  })

  it('a loss before React commits withdraws Copy; a click on the still-mounted control writes nothing', async () => {
    credit()
    renderStrip()
    await openRow()
    const copy = await screen.findByRole('button', { name: 'Copy command' })
    // The authority-changing frame arrives at ingress; the button is still the live one on screen.
    authority.observe(scope, frame(4), RUNTIME)
    expect(copy.isConnected).toBe(true)
    expect(screen.getByRole('button', { name: 'Copy command' })).toBe(copy)
    fireEvent.click(copy)
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Copy command' })).toBeNull())
    expect(writes).toEqual([])
    expect(pre()).toBe(PREVIEW)
  })

  it('a late reply after the opening was lost is discarded and the preview stays', async () => {
    credit()
    const held = holdReplies()
    renderStrip()
    await openRow()
    await waitFor(() => expect(commandReads()).toHaveLength(1))
    authority.invalidate(null)
    await act(async () => held.answer({ command: EXACT }))
    expect(screen.queryByRole('button', { name: 'Copy command' })).toBeNull()
    expect(pre()).toBe(PREVIEW)
  })

  it('a reply from another runtime is discarded, and the opening stays lost', async () => {
    credit()
    hoisted.replyRuntime = 'runtime-b'
    renderStrip()
    await openRow()
    await waitFor(() => expect(commandReads()).toHaveLength(1))
    // Give the discarded reply every chance to land.
    await act(async () => {})
    expect(screen.queryByRole('button', { name: 'Copy command' })).toBeNull()
    expect(pre()).toBe(PREVIEW)
    // The unchanged stream from the crediting runtime cannot revive this opening.
    authority.observe(scope, frame(3), RUNTIME)
    await act(async () => {})
    expect(screen.queryByRole('button', { name: 'Copy command' })).toBeNull()
    expect(commandReads()).toHaveLength(1)
  })

  it('a stream frame from another runtime withdraws Copy before any click', async () => {
    credit()
    renderStrip()
    await openRow()
    await screen.findByRole('button', { name: 'Copy command' })
    authority.observe(scope, frame(3), 'runtime-b')
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Copy command' })).toBeNull())
    expect(pre()).toBe(PREVIEW)
  })

  it('a session change closes the dialog; switching back never revives it, even with a held reply', async () => {
    credit()
    const held = holdReplies()
    const strip = renderStrip()
    await openRow()
    await waitFor(() => expect(commandReads()).toHaveLength(1))
    strip.switchSession('session-other')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    strip.switchSession(SESSION)
    await act(async () => held.answer({ command: EXACT }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(writes).toEqual([])
    // A fresh opening on current credit recovers.
    hoisted.rpc.mockImplementation(async (_target, method) =>
      method === 'agentSession.backgroundCommand' ? { command: EXACT } : { ok: false }
    )
    await openRow()
    await screen.findByRole('button', { name: 'Copy command' })
    expect(pre()).toBe(EXACT)
    expect(commandReads()).toHaveLength(2)
  })

  it('Copy withdrawn while it has focus hands focus to Close', async () => {
    credit()
    renderStrip()
    const dialog = await openRow()
    const copy = await screen.findByRole('button', { name: 'Copy command' })
    act(() => copy.focus())
    expect(document.activeElement).toBe(copy)
    act(() => authority.observe(scope, frame(4), RUNTIME))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Copy command' })).toBeNull())
    expect(document.activeElement).toBe(dialog.querySelector('[data-slot="dialog-close"]'))
  })

  it('a revoke while the scroll area has focus, and the preview then fits, hands focus to Close', async () => {
    // No layout here: only the exact text overflows, so only it makes the block a tab stop.
    const scrollHeight = vi
      .spyOn(HTMLElement.prototype, 'scrollHeight', 'get')
      .mockImplementation(function (this: HTMLElement) {
        return this.tagName === 'PRE' && this.textContent === EXACT ? 500 : 0
      })
    try {
      credit()
      renderStrip()
      const dialog = await openRow()
      await screen.findByRole('button', { name: 'Copy command' })
      const block = dialog.querySelector('pre')!
      await waitFor(() => expect(block.tabIndex).toBe(0))
      act(() => block.focus())
      expect(document.activeElement).toBe(block)
      act(() => authority.observe(scope, frame(4), RUNTIME))
      await waitFor(() => expect(pre()).toBe(PREVIEW))
      await waitFor(() =>
        expect(document.activeElement).toBe(dialog.querySelector('[data-slot="dialog-close"]'))
      )
    } finally {
      scrollHeight.mockRestore()
    }
  })

  it('without output yet, says so in a short line', async () => {
    credit()
    renderStrip()
    await openRow()
    expect(await screen.findByText('No output yet.')).toBeInTheDocument()
  })
})

const historyReads = () =>
  hoisted.rpc.mock.calls.filter(([, method]) => method === 'agentSession.history')

function makeHistoryPage(blocks: NativeChatBackgroundTaskBlock[], hasOlder = false) {
  return {
    ok: true,
    page: {
      items: [{ id: 'item-1', body: { kind: 'message', role: 'system', blocks } }],
      hasOlder,
      window: hasOlder ? { oldest: { epoch: 'e', sequence: 1 } } : {}
    }
  }
}

function makeProviderRow(providerId: string | undefined): WorkerDockRowView {
  return {
    id: 'row-1',
    dispatchId: 'child-1',
    source: SESSION,
    kind: 'command',
    name: 'Command',
    title: 'npm run watch',
    model: null,
    state: 'running',
    changedAt: 1,
    startedAt: 1,
    reason: null,
    settlement: null,
    resultId: null,
    stoppable: true,
    ...(providerId !== undefined ? { providerId } : {}),
    ownerActionsAvailable: true
  }
}

function renderProviderDialog(providerId: string | undefined) {
  const opener = document.createElement('button')
  document.body.append(opener)
  return render(
    <TooltipProvider>
      <WorkerDockProviderDetailsDialog
        row={makeProviderRow(providerId)}
        opener={opener}
        sessionId={SESSION}
        target={LOCAL}
        onClose={vi.fn()}
      />
    </TooltipProvider>
  )
}

describe('Worker Dock provider details background-task lookup', () => {
  it('matches an ACP-prefixed providerId against an unprefixed journal block on the first history page', async () => {
    const block: NativeChatBackgroundTaskBlock = {
      type: 'background-task',
      taskId: 'call_123',
      kind: 'command',
      label: 'npm run watch',
      state: 'working',
      summary: 'Watching 42 files for changes',
      outputFile: '/tmp/acp-watch.log'
    }
    hoisted.rpc.mockImplementation(async (_target, method) =>
      method === 'agentSession.history' ? makeHistoryPage([block], true) : { ok: false }
    )
    renderProviderDialog('acp-task:call_123')
    expect(await screen.findByText('Watching 42 files for changes')).toBeInTheDocument()
    expect(screen.getByText('Output: /tmp/acp-watch.log')).toBeInTheDocument()
    expect(screen.queryByText('No output yet.')).toBeNull()
    expect(historyReads()).toHaveLength(1)
  })

  it('keeps matching an unprefixed providerId against an identical journal block taskId', async () => {
    const block: NativeChatBackgroundTaskBlock = {
      type: 'background-task',
      taskId: 'task_456',
      kind: 'command',
      label: 'pytest -q',
      state: 'working',
      summary: 'Running 18 tests',
      outputFile: '/tmp/claude-task.log'
    }
    hoisted.rpc.mockImplementation(async (_target, method) =>
      method === 'agentSession.history' ? makeHistoryPage([block], true) : { ok: false }
    )
    renderProviderDialog('task_456')
    expect(await screen.findByText('Running 18 tests')).toBeInTheDocument()
    expect(screen.getByText('Output: /tmp/claude-task.log')).toBeInTheDocument()
    expect(screen.queryByText('No output yet.')).toBeNull()
    expect(historyReads()).toHaveLength(1)
  })

  it('does not falsely match an unrelated ACP providerId', async () => {
    const block: NativeChatBackgroundTaskBlock = {
      type: 'background-task',
      taskId: 'call_123',
      kind: 'command',
      label: 'npm run watch',
      state: 'working',
      summary: 'Watching 42 files for changes'
    }
    hoisted.rpc.mockImplementation(async (_target, method) =>
      method === 'agentSession.history' ? makeHistoryPage([block], false) : { ok: false }
    )
    renderProviderDialog('acp-task:other')
    await waitFor(() => expect(historyReads()).toHaveLength(1))
    expect(screen.getByText('No output yet.')).toBeInTheDocument()
    expect(screen.queryByText('Watching 42 files for changes')).toBeNull()
  })

  it.each([undefined, ''])('skips history RPC calls when providerId is %j', async (providerId) => {
    hoisted.rpc.mockImplementation(async (_target, method) =>
      method === 'agentSession.history' ? makeHistoryPage([], true) : { ok: false }
    )
    renderProviderDialog(providerId)
    await act(async () => {})
    expect(historyReads()).toHaveLength(0)
    expect(screen.getByText('No output yet.')).toBeInTheDocument()
  })
})
