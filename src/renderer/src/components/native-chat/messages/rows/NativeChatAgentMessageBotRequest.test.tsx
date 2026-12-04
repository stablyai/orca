// @vitest-environment happy-dom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { useLayoutEffect, useRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  BOT_REQUEST_FIXTURE_CHAT,
  botRequestMailFixture
} from '../../../../../../shared/agent-session/bot-request-mail.test-fixture'
import {
  NativeChatViewTabContext,
  releaseNativeChatViewTabs
} from '../../pane/ownership/native-chat-view-memory'
import { NativeChatBotFindUnfoldedContext } from '../../viewport/find/native-chat-find-query'
import { useNativeChatFindMatches } from '../../viewport/find/use-native-chat-find-matches'
import { NativeChatVisualOwnerContext } from '../../media/visuals/native-chat-visual-owner'
import { nativeChatRowCopyText } from '../actions/native-chat-message-copy-text'

// What the host says of each request: admitted or not; an older host names only the chat.
type Reading = { chatId?: string | null; admitted?: boolean }
const host = vi.hoisted(() => {
  const readings = new Map<string, Reading>()
  return { readings }
})
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (
    _target: unknown,
    _method: string,
    { messageId }: { messageId: string }
  ) => ({ outcome: null, answer: null, mailIds: [], ...host.readings.get(messageId) })
}))

const { NativeChatAgentMessageCard } = await import('./NativeChatAgentMessageCard')

const TAB = { tabId: 'tab-bot-request', worktreeId: 'wt-bot-request', conversation: 'claude:s1' }
const OWNER = {
  target: { kind: 'local' as const },
  sessionId: BOT_REQUEST_FIXTURE_CHAT,
  worktreeId: TAB.worktreeId
}
const NOTE = 'Copy includes hidden notes.'
const HANDOFF = 'This chat now owns the job.'

type Mail = ReturnType<typeof botRequestMailFixture>

function Transcript({
  message,
  query,
  report
}: {
  message: Mail
  query: string
  report: (count: number) => void
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLElement>(null)
  const find = useNativeChatFindMatches({
    rootRef,
    barRef,
    query,
    isVisible: true,
    revealMatch: () => {}
  })
  useLayoutEffect(() => {
    report(find.matchCount)
  })
  return (
    <div ref={rootRef}>
      <div data-native-chat-scroll="">
        <div data-native-chat-transcript-column="">
          <NativeChatCard message={message} />
        </div>
      </div>
    </div>
  )
}

function NativeChatCard({ message }: { message: Mail }) {
  return <NativeChatAgentMessageCard message={message} from={message.from} onRefolded={() => {}} />
}

let next = 0
const ADMITTED: Reading = { chatId: BOT_REQUEST_FIXTURE_CHAT, admitted: true }

/** A bot chat showing one request mail; with Find open (`find`) every row unfolds. */
async function show(
  reading: Reading,
  {
    delivered,
    purpose = 'question',
    find = true,
    mailbox,
    confirmed = reading === ADMITTED
  }: {
    delivered?: 'rule' | 'answers-there'
    purpose?: 'question' | 'handoff'
    find?: boolean
    mailbox?: string
    confirmed?: boolean
  } = {}
) {
  next += 1
  const message = botRequestMailFixture({
    purpose,
    messageId: `msg_find_${next}`,
    delivered,
    mailbox
  })
  host.readings.set(message.id, reading)
  let count = -1
  const at = (query: string) => (
    <TooltipProvider>
      <NativeChatViewTabContext value={TAB}>
        <NativeChatVisualOwnerContext.Provider value={OWNER}>
          <NativeChatBotFindUnfoldedContext value={find}>
            <Transcript message={message} query={query} report={(found) => (count = found)} />
          </NativeChatBotFindUnfoldedContext>
        </NativeChatVisualOwnerContext.Provider>
      </NativeChatViewTabContext>
    </TooltipProvider>
  )
  const view = render(at(''))
  if (!find) {
    fireEvent.click(view.getByRole('button', { expanded: false }))
  }
  // The host is asked once; a confirmed request redraws without the notes.
  await waitFor(() => expect(view.container.textContent?.includes(NOTE)).toBe(confirmed))
  if (!confirmed) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return {
    message,
    view,
    text: () => view.container.textContent ?? '',
    matches: async (query: string) => {
      view.rerender(at(query))
      await waitFor(() => expect(count).toBeGreaterThanOrEqual(0))
      return count
    }
  }
}

beforeEach(() => {
  vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 10, 30, 12))
  useAppStore.setState({
    unifiedTabsByWorktree: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: find reads only a tab's id.
      [TAB.worktreeId]: [{ id: TAB.tabId } as Tab]
    }
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  releaseNativeChatViewTabs([TAB.tabId])
})

it("shows a request this chat's host confirms without Orca's notes, and Find agrees", async () => {
  for (const delivered of [undefined, 'rule', 'answers-there'] as const) {
    const row = await show(ADMITTED, { delivered })
    expect(row.text()).toContain('Check the Linux tarball steps against the new layout.')
    expect(row.text()).not.toContain('botRequest')
    expect(row.text()).not.toContain('Status never wakes')
    expect(await row.matches('tarball')).toBe(1)
    expect(await row.matches('answerAppears')).toBe(0)
    expect(await row.matches('Status never wakes')).toBe(0)
    expect(await row.matches('hidden notes')).toBe(0)
    expect(row.text()).not.toContain(HANDOFF)
    // Copy still gives the whole message.
    expect(nativeChatRowCopyText(row.message)).toContain('answerAppears')
    cleanup()
  }
})

it("says a handoff's meaning, and keeps both lines outside the details' cut", async () => {
  const row = await show(ADMITTED, { purpose: 'handoff', find: false })
  const said = (words: string) =>
    [...row.view.container.querySelectorAll('p')].find((node) => node.textContent === words)
  const body = [...row.view.container.querySelectorAll('[data-native-chat-find-entry]')][0]
  const cut = '[class*="max-h-[86px]"]'
  expect(body?.closest(cut)).not.toBeNull()
  for (const words of [HANDOFF, NOTE]) {
    expect(said(words)).toBeDefined()
    expect(said(words)?.closest(cut)).toBeNull()
  }
  expect(await row.matches('owns the job')).toBe(0)
})

it("shows a request a Run's coordinator read through the Run's mailbox without the notes", async () => {
  // The record names the Run's mailbox, so it names no chat.
  const row = await show(
    { chatId: null, admitted: true },
    { mailbox: 'run:run_docs', confirmed: true }
  )
  expect(row.text()).not.toContain('botRequest')
  expect(await row.matches('tarball')).toBe(1)
  expect(await row.matches('answerAppears')).toBe(0)
})

it('shows the whole mail as today when the host admitted no such request for this chat', async () => {
  for (const [reading, mailbox] of [
    [{ chatId: null, admitted: false }, undefined],
    [{ chatId: null, admitted: true }, 'orca_session_id:33333333-3333-4333-8333-333333333333'],
    // Older hosts: another chat, none, or nothing said; and a Run's mail they cannot confirm.
    [{ chatId: 'another-chat' }, undefined],
    [{ chatId: null }, undefined],
    [{}, undefined],
    [{ chatId: null }, 'run:run_docs']
  ] as const) {
    const row = await show(reading, { mailbox })
    expect(row.text()).toContain('botRequest')
    expect(row.text()).not.toContain(NOTE)
    expect(row.text()).not.toContain(HANDOFF)
    expect(await row.matches('answerAppears')).toBe(1)
    cleanup()
  }
})
