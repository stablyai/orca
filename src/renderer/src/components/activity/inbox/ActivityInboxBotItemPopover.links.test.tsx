// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { LinkActionPopover } from '@/components/link-actions/LinkActionPopover'
import {
  NativeChatLinkActionRequestContext,
  NativeChatLinkClickContext
} from '@/components/native-chat/links/actions/native-chat-link-click-context'
import { NativeChatAttachmentOpener } from '@/components/native-chat/media/text/NativeChatTextAttachments'
import { BotItemChatLink } from '@/components/bots/items/BotItemChatLink'
import { BotItemCommentFiles } from '@/components/bots/items/BotItemCommentFiles'
import { BotItemLinkChips } from '@/components/bots/items/BotItemLinkChips'
import { BotItemLinkRowList } from '@/components/bots/items/BotItemLinks'
import { BotItemMarkdown } from '@/components/bots/items/BotItemMarkdown'
import { ItemWaitEndedLine } from '@/components/bots/items/ItemWaitLines'
import { useBotItemLinkHost } from '@/components/bots/items/bot-item-link-opened'
import type { BotItemFileContext } from '@/components/bots/items/bot-item-file-open'
import { openBotSession } from '@/components/bots/bot-session-open'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { openRoutedHttpLink } from '@/lib/browser/navigation/http-link-destinations'
import { openOrchestrationWorker } from '@/lib/open-orchestration-worker'
import { stopOrchestrationWorker } from '@/lib/stop-orchestration-worker'
import { openDetectedFilePath } from '@/components/terminal-pane/links/files/terminal-file-open-routing'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../../../../shared/agent-session/agent-session-attachments'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import type { BotItemLinkView } from '../../../../../shared/bots/bot-items'
import { ActivityInboxBotItemPopoverFrame } from './ActivityInboxBotItemPopover'

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn(), warning: vi.fn() }
}))
vi.mock('@/components/bots/bot-session-open', () => ({ openBotSession: vi.fn() }))
vi.mock('@/lib/open-orchestration-worker', () => ({
  openOrchestrationWorker: vi.fn(),
  revealWorkerPane: vi.fn()
}))
vi.mock('@/lib/stop-orchestration-worker', () => ({
  stopOrchestrationWorker: vi.fn(async () => {})
}))
vi.mock('@/lib/browser/navigation/app-http-link-open', async (orig) => {
  const actual = await orig<Record<string, unknown>>()
  return { ...actual, openAppHttpLink: vi.fn(() => 'system') }
})
vi.mock('@/lib/browser/navigation/http-link-destinations', async (orig) => {
  const actual = await orig<Record<string, unknown>>()
  return { ...actual, openRoutedHttpLink: vi.fn(() => 'orca') }
})
vi.mock('@/components/terminal-pane/links/files/terminal-file-open-routing', () => ({
  openDetectedFilePath: vi.fn()
}))
vi.mock('@/components/bots/BotGroupTranscriptOwner', () => ({
  useBotGroupFileContexts: () => new Map([[fixtureCos.id, MOCK_FILE_CONTEXT]])
}))

const openPreviewMock = vi.fn()
const MOCK_PREVIEW_OPENER = { canOpen: () => true, open: openPreviewMock }

const MOCK_FILE_CONTEXT: BotItemFileContext = {
  fileLinkContext: {
    worktreeId: 'folder:fw-cos',
    worktreePath: '/bots/cos',
    runtimeEnvironmentId: null,
    sourceTabId: 'tab-cos'
  },
  runtimeContext: {
    worktreeId: 'folder:fw-cos',
    worktreePath: '/bots/cos',
    target: { kind: 'local' }
  }
}

const SAMPLE_LINKS: readonly BotItemLinkView[] = [
  {
    kind: 'pr',
    ref: 'stablyai/orca#66465',
    pr: {
      shown: true,
      ref: 'stablyai/orca#66465',
      number: 66465,
      url: 'https://github.com/stablyai/orca/pull/66465',
      state: 'open',
      checks: null,
      review: null,
      title: 'Fix popover link close',
      checkedAt: 500
    }
  },
  {
    kind: 'url',
    ref: 'https://docs.example.com/guide'
  },
  {
    kind: 'dispatch',
    ref: 'disp-1',
    latest: null,
    title: 'Run triage worker',
    state: 'working',
    host: 'local',
    startedAt: 300,
    settledAt: null,
    report: null,
    pr: null
  },
  {
    kind: 'file',
    ref: 'notes.md'
  },
  {
    kind: 'file',
    ref: '../outside.md'
  }
]

const initialState = useAppStore.getState()

function setPlainLinkBehavior(behavior: 'actions' | 'open' | 'none'): void {
  useAppStore.setState({
    settings: createGlobalSettingsFixture({ terminalLinkClickBehavior: behavior })
  })
}

function PopoverLinkHarness({
  withFileContext = true,
  onOpenChangeSpy,
  children
}: {
  withFileContext?: boolean
  onOpenChangeSpy?: (open: boolean) => void
  children: React.ReactNode
}): React.JSX.Element {
  const [open, setOpen] = useState(true)
  const handleOpenChange = (next: boolean): void => {
    onOpenChangeSpy?.(next)
    setOpen(next)
  }
  return (
    <TooltipProvider>
      <ActivityInboxBotItemPopoverFrame
        bot={fixtureCos}
        itemTitle="Item 4739"
        open={open}
        onOpenChange={handleOpenChange}
        onOpenInBot={() => handleOpenChange(false)}
        renderAnchor={(_controlsId, anchorRef) => (
          <div ref={anchorRef}>
            <button type="button" data-activity-inbox-row-button="">
              Activity row
            </button>
          </div>
        )}
      >
        {() => <ItemLinkSurface withFileContext={withFileContext}>{children}</ItemLinkSurface>}
      </ActivityInboxBotItemPopoverFrame>
    </TooltipProvider>
  )
}

function ItemLinkSurface({
  withFileContext,
  children
}: {
  withFileContext: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const pane = useRef<HTMLDivElement | null>(null)
  const fileLinkContext = withFileContext ? MOCK_FILE_CONTEXT.fileLinkContext : null
  const links = useBotItemLinkHost(fileLinkContext, pane)
  return (
    <div ref={pane} {...links.paneProps}>
      <NativeChatLinkClickContext value={links.onLinkClick}>
        <NativeChatLinkActionRequestContext value={links.linkActionHost}>
          {children}
        </NativeChatLinkActionRequestContext>
      </NativeChatLinkClickContext>
      <LinkActionPopover
        request={links.linkActionRequest}
        onClose={links.closeLinkActions}
        onOpenSettings={links.onOpenSettings}
      />
    </div>
  )
}

const previousApiDescriptor = Object.getOwnPropertyDescriptor(window, 'api')
let windowOpenSpy: { mockRestore: () => void } | null = null

const openMailto = vi.fn(async (_url: string) => {})

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Orca' })
  windowOpenSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
  Object.defineProperty(window, 'api', {
    configurable: true,
    writable: true,
    value: {
      ui: { writeClipboardText: vi.fn(async () => {}) },
      shell: { openMailto }
    }
  })
  useAppStore.setState({
    ...initialState,
    folderWorkspaces: [makeFolderWorkspace({ id: 'fw-cos', name: 'CoS', folderPath: '/bots/cos' })],
    settings: createGlobalSettingsFixture({ terminalLinkClickBehavior: 'open' })
  })
})

afterEach(() => {
  cleanup()
  windowOpenSpy?.mockRestore()
  windowOpenSpy = null
  vi.unstubAllGlobals()
  if (previousApiDescriptor) {
    Object.defineProperty(window, 'api', previousApiDescriptor)
  } else {
    Reflect.deleteProperty(window, 'api')
  }
  useAppStore.setState(initialState)
})

describe('Linear item link titles', () => {
  const issue = (id: string, title: string, url: string) => ({
    fetchedAt: 1,
    data: {
      id,
      identifier: 'ENG-12',
      title,
      url,
      state: { name: 'Todo', type: 'unstarted', color: '#999999' },
      team: { id: 't1', name: 'Eng', key: 'ENG' },
      labels: [],
      labelIds: [],
      priority: 0,
      updatedAt: '2026-11-14T00:00:00Z'
    }
  })
  const local = issue('local', 'Export invoices', 'https://linear.app/globex/issue/ENG-12')
  const other = issue('other', 'Share dialog', 'https://linear.app/acme/issue/ENG-12')

  it.each([
    ['matching issue', 'globex/issue/ENG-12', [local], 'Export invoices ENG-12'],
    ['different key', 'globex/issue/ENG-13', [local], 'ENG-13'],
    ['different organization', 'globex/issue/ENG-12', [other], 'ENG-12'],
    ['matching issue first', 'globex/issue/ENG-12', [local, other], 'Export invoices ENG-12'],
    ['matching issue last', 'globex/issue/ENG-12', [other, local], 'Export invoices ENG-12'],
    [
      'invalid cached URL',
      'globex/issue/ENG-12',
      [issue('unknown', 'Unknown', 'invalid')],
      'ENG-12'
    ],
    ['missing link organization', 'issue/ENG-12', [local], 'ENG-12'],
    ['mixed case', 'GlobEX/issue/eng-12/details', [local], 'Export invoices ENG-12']
  ] as const)('labels the row and chip for %s', (_, path, entries, expected) => {
    const links: BotItemLinkView[] = [{ kind: 'url', ref: `https://linear.app/${path}` }]
    useAppStore.setState({
      linearIssueCache: Object.fromEntries(entries.map((entry) => [entry.data.id, entry]))
    })
    render(
      <TooltipProvider>
        <BotItemLinkRowList bot={fixtureCos} links={links} chat="Home Chat" />
        <BotItemLinkChips bot={fixtureCos} links={links} chat="Home Chat" />
      </TooltipProvider>
    )

    expect(screen.getAllByRole('button', { name: expected })).toHaveLength(2)
  })
})

describe('ActivityInboxBotItemPopover link dismissal', () => {
  it('closes on direct PR, web, worker, file, and chat link clicks while keeping Stop and refused files open', () => {
    const onOpenChange = vi.fn()
    render(
      <PopoverLinkHarness onOpenChangeSpy={onOpenChange}>
        <BotItemLinkChips bot={fixtureCos} links={SAMPLE_LINKS} chat="Home Chat" />
      </PopoverLinkHarness>
    )

    // Non-link controls inside the worker chip must keep the popover open.
    fireEvent.click(screen.getByRole('button', { name: 'Stop Run triage worker' }))
    expect(stopOrchestrationWorker).toHaveBeenCalledTimes(1)
    expect(onOpenChange).not.toHaveBeenCalled()

    // Refused file path outside the bot's folder shows a toast and must keep the popover open.
    fireEvent.click(screen.getByRole('button', { name: 'outside.md' }))
    expect(openDetectedFilePath).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()

    // Direct click on PR chip closes the popover.
    fireEvent.click(screen.getByRole('button', { name: /Fix popover link close/ }))
    expect(openRoutedHttpLink).toHaveBeenCalledWith(
      'https://github.com/stablyai/orca/pull/66465',
      expect.anything()
    )
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(screen.queryByRole('dialog', { name: 'Item 4739' })).toBeNull()

    // External URL chip closes when plainClickBehavior is 'none' (system browser fallback).
    cleanup()
    vi.clearAllMocks()
    setPlainLinkBehavior('none')
    render(
      <PopoverLinkHarness onOpenChangeSpy={onOpenChange}>
        <BotItemLinkChips bot={fixtureCos} links={SAMPLE_LINKS} chat="Home Chat" />
      </PopoverLinkHarness>
    )
    fireEvent.click(screen.getByRole('button', { name: /docs\.example\.com/ }))
    expect(openAppHttpLink).toHaveBeenCalledWith(
      'https://docs.example.com/guide',
      expect.objectContaining({ destination: 'system' })
    )
    expect(onOpenChange).toHaveBeenCalledWith(false)

    // Worker chip opens the worker and closes the popover.
    cleanup()
    vi.clearAllMocks()
    render(
      <PopoverLinkHarness onOpenChangeSpy={onOpenChange}>
        <BotItemLinkChips bot={fixtureCos} links={SAMPLE_LINKS} chat="Home Chat" />
      </PopoverLinkHarness>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Run triage worker' }))
    expect(openOrchestrationWorker).toHaveBeenCalledTimes(1)
    expect(onOpenChange).toHaveBeenCalledWith(false)

    // File chip inside the bot's folder opens the file and closes the popover.
    cleanup()
    vi.clearAllMocks()
    setPlainLinkBehavior('open')
    render(
      <PopoverLinkHarness onOpenChangeSpy={onOpenChange}>
        <BotItemLinkChips bot={fixtureCos} links={SAMPLE_LINKS} chat="Home Chat" />
      </PopoverLinkHarness>
    )
    fireEvent.click(screen.getByRole('button', { name: 'notes.md' }))
    expect(openDetectedFilePath).toHaveBeenCalledTimes(1)
    expect(onOpenChange).toHaveBeenCalledWith(false)

    // Overflow row list (used inside +N popover): worker row closes, Stop stays open.
    cleanup()
    vi.clearAllMocks()
    render(
      <PopoverLinkHarness onOpenChangeSpy={onOpenChange}>
        <BotItemLinkRowList bot={fixtureCos} links={SAMPLE_LINKS} chat="Home Chat" />
      </PopoverLinkHarness>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Stop Run triage worker' }))
    expect(onOpenChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /^Run triage worker/ }))
    expect(openOrchestrationWorker).toHaveBeenCalledTimes(1)
    expect(onOpenChange).toHaveBeenCalledWith(false)

    // Chat link row and wait-ended "Open chat" link both close the popover.
    cleanup()
    vi.clearAllMocks()
    render(
      <PopoverLinkHarness onOpenChangeSpy={onOpenChange}>
        <BotItemChatLink
          bot={fixtureCos}
          chat={{ sessionId: 'sess-1', isHome: false, gone: false }}
          title="PR triage chat"
        />
      </PopoverLinkHarness>
    )
    fireEvent.click(screen.getByRole('button', { name: 'PR triage chat' }))
    expect(openBotSession).toHaveBeenCalledWith(fixtureCos, 'sess-1')
    expect(onOpenChange).toHaveBeenCalledWith(false)

    cleanup()
    vi.clearAllMocks()
    render(
      <PopoverLinkHarness onOpenChangeSpy={onOpenChange}>
        <ItemWaitEndedLine
          bot={fixtureCos}
          ended={{
            id: 'wait-1',
            name: 'CI',
            ending: { kind: 'deadline', at: 1_700_000_000_000 },
            chatId: 'sess-wait'
          }}
        />
      </PopoverLinkHarness>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open chat' }))
    expect(openBotSession).toHaveBeenCalledWith(fixtureCos, 'sess-wait')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('keeps the Activity popover open while LinkActionPopover is open, and closes when an action or settings is picked', async () => {
    setPlainLinkBehavior('actions')
    const onOpenChange = vi.fn()
    render(
      <PopoverLinkHarness onOpenChangeSpy={onOpenChange}>
        <BotItemLinkChips bot={fixtureCos} links={SAMPLE_LINKS} chat="Home Chat" />
      </PopoverLinkHarness>
    )

    // Plain click in actions mode opens LinkActionPopover without closing the Activity popover.
    fireEvent.click(screen.getByRole('button', { name: /Fix popover link close/ }))
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Item 4739' })).toBeTruthy()

    // Copy link inside LinkActionPopover keeps both open.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy link' }))
      await Promise.resolve()
    })
    expect(onOpenChange).not.toHaveBeenCalled()

    // Pressing Escape dismisses only LinkActionPopover, leaving the Activity popover open.
    const actionPopover = document.querySelector('[data-link-action-popover]')
    expect(actionPopover).not.toBeNull()
    fireEvent.keyDown(actionPopover!, { key: 'Escape', bubbles: true, cancelable: true })
    expect(document.querySelector('[data-link-action-popover]')).toBeNull()
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Item 4739' })).toBeTruthy()

    // Re-open LinkActionPopover and pick an open destination -> closes the Activity popover.
    fireEvent.click(screen.getByRole('button', { name: /Fix popover link close/ }))
    const openAction = document.querySelector('[data-link-action-popover] button:not([aria-label])')
    expect(openAction).not.toBeNull()
    fireEvent.click(openAction!)
    expect(openRoutedHttpLink).toHaveBeenCalledTimes(1)
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(screen.queryByRole('dialog', { name: 'Item 4739' })).toBeNull()

    // Clicking Terminal link settings inside LinkActionPopover also closes the Activity popover.
    cleanup()
    vi.clearAllMocks()
    render(
      <PopoverLinkHarness onOpenChangeSpy={onOpenChange}>
        <BotItemLinkChips bot={fixtureCos} links={SAMPLE_LINKS} chat="Home Chat" />
      </PopoverLinkHarness>
    )
    fireEvent.click(screen.getByRole('button', { name: /Fix popover link close/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Terminal link settings' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('closes on Cmd-click even in actions mode, and handles markdown, item, and attachment links', async () => {
    setPlainLinkBehavior('actions')
    const onOpenChange = vi.fn()
    render(
      <PopoverLinkHarness onOpenChangeSpy={onOpenChange}>
        <BotItemMarkdown text="See [PR #66465](https://github.com/stablyai/orca/pull/66465), [email](mailto:hi@example.com), and [section](#details)." />
      </PopoverLinkHarness>
    )

    // Fragment link and macOS Ctrl+Click (context menu) do not navigate away and keep the popover open.
    fireEvent.click(screen.getByRole('link', { name: 'section' }))
    fireEvent.click(screen.getByRole('link', { name: 'PR #66465' }), { ctrlKey: true })
    await act(async () => {
      await Promise.resolve()
    })
    expect(onOpenChange).not.toHaveBeenCalled()

    // Cmd+Click on markdown link opens directly and closes immediately even in actions mode.
    fireEvent.click(screen.getByRole('link', { name: 'PR #66465' }), { metaKey: true })
    expect(openRoutedHttpLink).toHaveBeenCalledTimes(1)
    expect(onOpenChange).toHaveBeenCalledWith(false)

    // Plain mailto click in actions mode shows the chooser: nothing opens, popover stays.
    cleanup()
    vi.clearAllMocks()
    render(
      <PopoverLinkHarness onOpenChangeSpy={onOpenChange}>
        <BotItemMarkdown text="Contact [email](mailto:hi@example.com)." />
      </PopoverLinkHarness>
    )
    fireEvent.click(screen.getByRole('link', { name: 'email' }))
    await act(async () => {
      await Promise.resolve()
    })
    expect(openMailto).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(document.querySelector('[data-link-action-popover]')).not.toBeNull()
    fireEvent.click(document.querySelector('[data-link-action-popover] button:not([aria-label])')!)
    expect(openMailto).toHaveBeenCalledWith('mailto:hi@example.com')
    expect(onOpenChange).toHaveBeenCalledWith(false)

    // Cmd-click in actions mode opens directly without the chooser.
    cleanup()
    vi.clearAllMocks()
    render(
      <PopoverLinkHarness onOpenChangeSpy={onOpenChange}>
        <BotItemMarkdown text="Contact [email](mailto:hi@example.com)." />
      </PopoverLinkHarness>
    )
    fireEvent.click(screen.getByRole('link', { name: 'email' }), { metaKey: true })
    await act(async () => {
      await Promise.resolve()
    })
    expect(openMailto).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-link-action-popover]')).toBeNull()
    expect(onOpenChange).toHaveBeenCalledWith(false)

    // Plain click in none mode leaves the link to default handling: no handoff, no chooser.
    cleanup()
    vi.clearAllMocks()
    setPlainLinkBehavior('none')
    render(
      <PopoverLinkHarness onOpenChangeSpy={onOpenChange}>
        <BotItemMarkdown text="Contact [email](mailto:hi@example.com)." />
      </PopoverLinkHarness>
    )
    fireEvent.click(screen.getByRole('link', { name: 'email' }))
    await act(async () => {
      await Promise.resolve()
    })
    expect(openMailto).not.toHaveBeenCalled()
    expect(document.querySelector('[data-link-action-popover]')).toBeNull()
    expect(onOpenChange).not.toHaveBeenCalled()
    setPlainLinkBehavior('actions')

    // Plain click in open mode hands off to the mail app and closes.
    cleanup()
    vi.clearAllMocks()
    setPlainLinkBehavior('open')
    render(
      <PopoverLinkHarness onOpenChangeSpy={onOpenChange}>
        <BotItemMarkdown text="Contact [email](mailto:hi@example.com)." />
      </PopoverLinkHarness>
    )
    fireEvent.click(screen.getByRole('link', { name: 'email' }))
    await act(async () => {
      await Promise.resolve()
    })
    expect(openMailto).toHaveBeenCalledWith('mailto:hi@example.com')
    expect(onOpenChange).toHaveBeenCalledWith(false)
    setPlainLinkBehavior('actions')

    // Fallback when fileContext is missing: plain web anchor still closes after default action.
    cleanup()
    vi.clearAllMocks()
    render(
      <PopoverLinkHarness withFileContext={false} onOpenChangeSpy={onOpenChange}>
        <BotItemMarkdown text="Open [docs](https://docs.example.com/guide)." />
      </PopoverLinkHarness>
    )
    fireEvent.click(screen.getByRole('link', { name: 'docs' }))
    await act(async () => {
      await Promise.resolve()
    })
    expect(onOpenChange).toHaveBeenCalledWith(false)

    // Inline item:<n> link (role="link" without href) closes on click and Enter.
    cleanup()
    vi.clearAllMocks()
    render(
      <PopoverLinkHarness onOpenChangeSpy={onOpenChange}>
        <a role="link" tabIndex={0}>
          #42
        </a>
      </PopoverLinkHarness>
    )
    fireEvent.keyDown(screen.getByRole('link', { name: '#42' }), { key: 'Enter', bubbles: true })
    expect(onOpenChange).toHaveBeenCalledWith(false)

    // Comment attachment falling back to in-card preview keeps the popover open.
    cleanup()
    vi.clearAllMocks()
    setPlainLinkBehavior('none')
    const attachmentPath = `/bots/cos/${AGENT_SESSION_ATTACHMENTS_DIR_NAME}/11111111-2222-3333-4444-555555555555/paste-1.txt`
    render(
      <PopoverLinkHarness onOpenChangeSpy={onOpenChange}>
        <NativeChatAttachmentOpener.Provider value={MOCK_PREVIEW_OPENER}>
          <BotItemCommentFiles paths={[attachmentPath]} />
        </NativeChatAttachmentOpener.Provider>
      </PopoverLinkHarness>
    )
    fireEvent.click(screen.getByRole('link', { name: 'paste-1.txt' }))
    expect(openPreviewMock).toHaveBeenCalledWith(attachmentPath)
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('restores focus to the Activity row when focus falls to body, and preserves focus moved to an in-app target', async () => {
    setPlainLinkBehavior('open')
    render(
      <PopoverLinkHarness>
        <BotItemLinkChips bot={fixtureCos} links={SAMPLE_LINKS} chat="Home Chat" />
      </PopoverLinkHarness>
    )

    fireEvent.click(screen.getByRole('button', { name: /Fix popover link close/ }))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Activity row' }))

    // If an in-app opener focuses a destination control, closing does not steal focus back.
    cleanup()
    const destination = document.createElement('button')
    destination.textContent = 'Opened tab'
    document.body.append(destination)
    vi.mocked(openBotSession).mockImplementationOnce(() => {
      destination.focus()
    })
    try {
      render(
        <PopoverLinkHarness>
          <BotItemChatLink
            bot={fixtureCos}
            chat={{ sessionId: 'sess-focus', isHome: false, gone: false }}
            title="Home Chat"
          />
        </PopoverLinkHarness>
      )
      fireEvent.click(screen.getByRole('button', { name: 'Home Chat' }))
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      expect(document.activeElement).toBe(destination)
    } finally {
      destination.remove()
    }
  })
})
