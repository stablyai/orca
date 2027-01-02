import { defineFixture } from '@/component-fixtures/component-fixture'
import { fixtureCos } from '@/component-fixtures/fixture-bot-panel'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import type { BotItemEvent, BotItemLinkView } from '#shared/bots/items/bot-items'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '#shared/agent-session/agent-session-attachments'
import { NativeChatMarkdown } from '@/components/native-chat/markdown/NativeChatMarkdown'
import { ActivityItemLinkBotContext } from '@/components/native-chat/markdown/native-chat-markdown-item-links'
import { BotItemBody } from '../BotItemView'

const NOW = 1_770_000_000_000

const fixtureBot = {
  ...fixtureCos,
  name: 'Fixture Bot'
}

const store = {
  folderWorkspaces: [
    makeFolderWorkspace({
      id: fixtureBot.folderWorkspaceId,
      projectGroupId: 'bots',
      name: fixtureBot.name,
      folderPath: '/home/fixture/.orca/bots/fixture-bot'
    })
  ]
}

function quietRuntime(): () => void {
  return () => {
    const runtime = window.api.runtime
    Reflect.set(window.api, 'runtime', {
      ...runtime,
      call: async () => ({ ok: true, result: { bots: [fixtureBot], groups: [] } })
    })
  }
}

const settledWorker = (index: number, title: string): BotItemLinkView => ({
  kind: 'dispatch',
  ref: `ctx_${index}`,
  latest: null,
  title,
  state: 'completed',
  host: null,
  startedAt: NOW - (index + 2) * 3_600_000,
  settledAt: NOW - (index + 1) * 3_600_000,
  report: { subject: 'Finished cleanly.', body: null },
  pr: null
})

const commentAttachmentPdf = `/home/fixture/.orca/${AGENT_SESSION_ATTACHMENTS_DIR_NAME}/11111111-1111-1111-1111-111111111111/sample-report-print.pdf`
const commentAttachmentNotes = `/home/fixture/.orca/${AGENT_SESSION_ATTACHMENTS_DIR_NAME}/22222222-2222-2222-2222-222222222222/review-checklist.md`

const completedItem = makeTestBotItem(104, {
  title: 'Prepare sample quarterly report drafts',
  owner: { botId: fixtureBot.id, name: 'Fixture Bot' },
  description: 'Assemble the HTML briefing page and printable PDF report for review.',
  status: 'done',
  doneMeans: 'Private HTML and printable PDF deliverables linked at the top of the item.',
  closeNote:
    'Ready for review: [Open HTML draft](deliverables/sample-report.html), [Print PDF](deliverables/sample-report.pdf), and see [Follow-up sign-off](item:105).',
  links: [
    settledWorker(1, 'Research pass'),
    settledWorker(2, 'Draft writer'),
    settledWorker(3, 'Fact check'),
    { kind: 'url', ref: 'https://example.com/reference-brief' },
    { kind: 'url', ref: 'https://example.com/review-agenda' },
    { kind: 'file', ref: 'deliverables/sample-report.pdf' },
    { kind: 'file', ref: 'deliverables/sample-report.html' }
  ]
})

const completedEvents: BotItemEvent[] = [
  {
    id: 'e1',
    kind: 'commented',
    actor: { kind: 'bot', botId: fixtureBot.id, chatId: 'chat-home' },
    data: {
      text: `Attached the final printable PDF and checklist.\n\n@"${commentAttachmentPdf}"\n@"${commentAttachmentNotes}"`
    },
    at: NOW - 10 * 60_000
  }
]

const readView = {
  item: completedItem,
  events: completedEvents,
  eventsRead: true,
  refreshed: true,
  hasEarlier: false,
  failed: false,
  deleted: false,
  loadEarlier: () => {},
  retry: () => {}
}

async function scrollToTop(frame: HTMLElement): Promise<void> {
  const scroller = frame.querySelector<HTMLElement>('.overflow-y-auto')
  if (!scroller) {
    return
  }
  scroller.scrollTop = 0
  scroller.dispatchEvent(new Event('scroll'))
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  )
}

/** Completed item at top: Deliverables bar + Markdown close note + promoted file chips. */
export const completedWithDeliverables = defineFixture({
  width: 380,
  store,
  setup: quietRuntime(),
  render: () => (
    <div className="flex h-[680px] flex-col bg-sidebar">
      <BotItemBody bot={fixtureBot} item={completedItem} view={readView} />
    </div>
  ),
  interact: scrollToTop
})

/** Narrow 300px desktop pane verifying fluid wrapping, sticky Deliverables bar, and zero clipping. */
export const narrowDesktopPane = defineFixture({
  width: 300,
  store,
  setup: quietRuntime(),
  render: () => (
    <div className="flex h-[680px] flex-col bg-sidebar">
      <BotItemBody bot={fixtureBot} item={completedItem} view={readView} />
    </div>
  )
})

const fiftyPdfLinks: BotItemLinkView[] = Array.from({ length: 50 }, (_, index) => ({
  kind: 'file' as const,
  ref: `deliverables/report-${String(index + 1).padStart(2, '0')}.pdf`
}))

const manyDeliverablesItem = makeTestBotItem(105, {
  title: 'Sample pack with 50 linked PDFs',
  owner: { botId: fixtureBot.id, name: 'Fixture Bot' },
  description: 'All sample appendices linked on the item alongside the executive summary.',
  status: 'done',
  doneMeans: 'Deliverables bar stays compact and Activity remains readable.',
  links: [...fiftyPdfLinks, { kind: 'file', ref: 'deliverables/executive-summary.html' }]
})

const manyDeliverablesView = {
  ...readView,
  item: manyDeliverablesItem
}

/** 50+ deliverables: sticky bar stays compact with +N overflow and Activity remains visible. */
export const manyDeliverables = defineFixture({
  width: 380,
  store,
  setup: quietRuntime(),
  render: () => (
    <div className="flex h-[620px] flex-col bg-sidebar">
      <BotItemBody bot={fixtureBot} item={manyDeliverablesItem} view={manyDeliverablesView} />
    </div>
  )
})

/** Clicking +N opens the bounded scrollable deliverables popover. */
export const manyDeliverablesOverflow = defineFixture({
  width: 380,
  store,
  setup: quietRuntime(),
  render: () => (
    <div className="flex h-[620px] flex-col bg-sidebar">
      <BotItemBody bot={fixtureBot} item={manyDeliverablesItem} view={manyDeliverablesView} />
    </div>
  ),
  interact: async (frame) => {
    const more = frame.querySelector<HTMLButtonElement>(
      '[data-bot-item-deliverables] button[aria-label$="more deliverables"]'
    )
    more?.click()
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
})

const CHAT_SAMPLE = [
  'Printable drafts are ready in the bot folder:',
  '',
  '- [Open sample report](deliverables/sample-report.html)',
  '- [Open sample printable copy](deliverables/sample-report.pdf)',
  '- [Read reviewer checklist](notes/review-checklist.md)',
  '- Tracking record: [Prepare sample quarterly report drafts](item:104)'
].join('\n')

/** Bot chat message distinguishing item:<n> pills from explicit HTML/PDF/generic file links. */
export const chatItemVsFileLinks = defineFixture({
  width: 440,
  store,
  setup: quietRuntime(),
  render: () => (
    <div className="native-chat-appearance bg-background p-4 text-sm text-chat-foreground">
      <ActivityItemLinkBotContext.Provider value={fixtureBot}>
        <NativeChatMarkdown content={CHAT_SAMPLE} variant="document" />
      </ActivityItemLinkBotContext.Provider>
    </div>
  )
})
