import { PanelRight, Quote, Send } from 'lucide-react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { Button } from '@/components/ui/button'
import { NativeChatPaneHeader } from '../pane/actions/NativeChatPaneHeader'
import { NativeChatSidePanelShell } from './NativeChatSidePanel'

const noop = (): void => {}

function MainTranscriptMock({ withQuotePopover }: { withQuotePopover?: boolean }) {
  return (
    <div className="flex flex-1 flex-col gap-4 px-6 pt-12 pb-6 text-sm text-chat-foreground">
      <div className="ml-auto max-w-md rounded-xl border border-chat-composer-border bg-chat-composer-surface px-3.5 py-2.5 text-chat-foreground-strong">
        Refactor the token verification middleware and add rate limiting on `/api`.
      </div>
      <div className="flex flex-col gap-2">
        <p className="leading-relaxed">
          I extracted JWT checks into{' '}
          <code className="rounded bg-muted px-1 py-0.5 text-chat-code">verifyJwt()</code> and wired
          a sliding-window limiter with per-route buckets.
        </p>
        {withQuotePopover ? (
          <div className="inline-flex w-fit items-center gap-0.5 rounded-lg border border-floating-border bg-popover p-0.5 shadow-floating">
            <Button variant="ghost" size="xs" type="button">
              <Quote />
              Add to chat
            </Button>
            <Button variant="ghost" size="xs" type="button">
              <PanelRight />
              Ask in side chat
            </Button>
          </div>
        ) : null}
        <p className="text-xs text-chat-foreground-faint">
          Running integration suite across 4 middleware specs…
        </p>
      </div>
    </div>
  )
}

function SidePanelTranscriptMock() {
  return (
    <div className="flex min-h-0 flex-1 flex-col justify-between">
      <div className="scrollbar-sleek flex flex-1 flex-col gap-3 overflow-y-auto px-3.5 py-3 text-sm text-chat-foreground">
        <div className="rounded-lg border border-chat-composer-border bg-background/70 px-3 py-2 text-xs text-chat-foreground-strong">
          <div className="mb-1 border-l-2 border-primary/50 pl-2 text-chat-foreground-faint">
            wired a sliding-window limiter with per-route buckets
          </div>
          Does this bucket key include the tenant ID or only client IP?
        </div>
        <div className="leading-relaxed text-chat-foreground">
          It keys on <code className="rounded bg-muted px-1 py-0.5 text-chat-code">tenantId</code>{' '}
          when authenticated and falls back to client IP for anonymous routes, so tenants do not
          share quota.
        </div>
      </div>
      <div className="border-t border-chat-composer-border p-2.5">
        <div className="flex items-center justify-between gap-2 rounded-lg border border-chat-composer-border bg-chat-composer-surface px-3 py-2 text-xs text-chat-foreground-faint">
          <span>Ask a follow-up or paste a screenshot…</span>
          <Send className="size-3.5 text-chat-foreground-faint" />
        </div>
      </div>
    </div>
  )
}

export const before = defineFixture({
  width: 960,
  render: () => (
    <div className="relative flex h-112 w-full overflow-hidden rounded-lg border border-border bg-chat-canvas">
      <div className="relative flex min-w-0 flex-1 flex-col">
        <NativeChatPaneHeader
          tabId="fixture-chat"
          worktreeId="fixture-workspace"
          groupId="fixture-group"
          nativeChat={{ sessionId: 'fixture-session', agent: 'claude' }}
          focused
          colorScheme={undefined}
        />
        <MainTranscriptMock />
      </div>
    </div>
  )
})

export const after = defineFixture({
  width: 960,
  render: () => (
    <div className="relative flex h-112 w-full overflow-hidden rounded-lg border border-border bg-chat-canvas [container-type:size]">
      <div className="relative flex min-w-0 flex-1 flex-col">
        <NativeChatPaneHeader
          tabId="fixture-chat"
          worktreeId="fixture-workspace"
          groupId="fixture-group"
          nativeChat={{ sessionId: 'fixture-session', agent: 'claude' }}
          focused
          colorScheme={undefined}
          sidePanel={{ open: true, toggle: noop }}
        />
        <MainTranscriptMock withQuotePopover />
      </div>
      <NativeChatSidePanelShell
        width={360}
        syncStatus={{ kind: 'behind', newTurns: 2 }}
        parentWorking
        onResizeWidth={noop}
        onReset={noop}
        onClose={noop}
      >
        <SidePanelTranscriptMock />
      </NativeChatSidePanelShell>
    </div>
  )
})
