import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import type { BotItemAsk } from '#shared/bots/items/bot-item-ask'
import type { BotItemCommentImage, BotItemEvent } from '#shared/bots/items/bot-items'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { NativeChatMarkdownImageOwnerContext } from '../../native-chat/media/images/native-chat-markdown-image-owner'
import { BotItemCommentCard } from './comments/BotItemCommentCard'
import type { BotItemQuickReplyActions } from './questions/use-bot-item-question-steps'

const AT = new Date(2026, 10, 20, 14, 58).getTime()
const bot = { ...fixtureCos, name: 'Design helper' }
const item = makeTestBotItem(801, {
  title: 'Choose layout for the deployment summary panel',
  status: 'needs_you'
})
const actions: BotItemQuickReplyActions = {
  send: () => {},
  edit: () => {},
  restore: () => true,
  type: () => {},
  otherDraftsScope: (askId) => `bot-item-other:fixture:${item.uid}:${askId}`
}

const LOCAL_CONTEXT: RuntimeFileOperationArgs = {
  target: { kind: 'local' },
  worktreeId: null,
  worktreePath: null
}
const IMAGE_OWNER = {
  fileLinkContext: null,
  runtimeContext: LOCAL_CONTEXT,
  isVisible: true,
  sessionId: 'fixture-bot-item-inline-images'
}

const OPTION_A_PATH =
  '/fixture/agent-session-attachments/11111111-2222-3333-4444-555555555555/option-a.png'
const OPTION_B_PATH =
  '/fixture/agent-session-attachments/22222222-3333-4444-5555-666666666666/option b.png'
const EXTRA_SHOT_PATH =
  '/fixture/agent-session-attachments/33333333-4444-5555-6666-777777777777/diagnostics-fallback.png'

const ATTACHMENTS: BotItemCommentImage[] = [
  { path: OPTION_A_PATH, name: 'option-a.png', bytes: 12_400 },
  { path: OPTION_B_PATH, name: 'option b.png', bytes: 13_100 },
  { path: EXTRA_SHOT_PATH, name: 'diagnostics-fallback.png', bytes: 9_800 }
]

function makeSyntheticCardPngBase64(
  title: string,
  subtitle: string,
  accent: string,
  bars: readonly number[]
): string {
  const canvas = document.createElement('canvas')
  canvas.width = 440
  canvas.height = 185
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    return ''
  }
  ctx.fillStyle = '#0f172a'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.strokeStyle = '#334155'
  ctx.lineWidth = 2
  ctx.strokeRect(10, 10, canvas.width - 20, canvas.height - 20)

  ctx.fillStyle = accent
  ctx.fillRect(24, 22, 10, 44)
  ctx.fillStyle = '#f8fafc'
  ctx.font = 'bold 22px system-ui, sans-serif'
  ctx.fillText(title, 46, 44)
  ctx.fillStyle = '#94a3b8'
  ctx.font = '14px system-ui, sans-serif'
  ctx.fillText(subtitle, 46, 64)

  bars.forEach((ratio, index) => {
    const y = 84 + index * 28
    ctx.fillStyle = '#1e293b'
    ctx.fillRect(24, y, 392, 18)
    ctx.fillStyle = accent
    ctx.fillRect(24, y, Math.round(392 * ratio), 18)
  })
  return canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '')
}

let cachedBytes: Record<string, string> | null = null
function syntheticBytes(): Record<string, string> {
  if (!cachedBytes) {
    cachedBytes = {
      [OPTION_A_PATH]: makeSyntheticCardPngBase64(
        'Option A — Compact Drawer',
        'Single column, high vertical density',
        '#3b82f6',
        [0.86, 0.62, 0.74]
      ),
      [OPTION_B_PATH]: makeSyntheticCardPngBase64(
        'Option B — Split Metrics',
        'Two-pane overview with live trend',
        '#10b981',
        [0.54, 0.91, 0.68]
      ),
      [EXTRA_SHOT_PATH]: makeSyntheticCardPngBase64(
        'Unreferenced Diagnostics',
        'Remains in bottom attachment strip',
        '#f59e0b',
        [0.42, 0.35, 0.79]
      )
    }
  }
  return cachedBytes
}

function setupSyntheticImages(): void {
  const originalReadFile = window.api.fs.readFile
  Reflect.set(window.api, 'fs', {
    ...window.api.fs,
    readFile: async (args: Parameters<typeof window.api.fs.readFile>[0]) => {
      const bytes = syntheticBytes()[args.filePath]
      if (bytes) {
        return { content: bytes, isBinary: true, mimeType: 'image/png' }
      }
      return originalReadFile(args)
    }
  })
}

const COMPARISON_ASK: BotItemAsk = {
  context: [
    '### Option A — Compact Drawer',
    '![Option A compact drawer](option-a.png)',
    '',
    '| Variant | Preview | Highlight |',
    '| --- | --- | --- |',
    '| Compact | ![Compact](./option-a.png) | Minimal chrome |',
    '| Split | ![Split](option%20b.png) | Persistent trend bars |',
    '',
    '```markdown',
    '![Example](diagnostics-fallback.png)',
    '```',
    '',
    'Unmatched reference stays safe: ![Missing preview](does-not-exist.png)'
  ].join('\n'),
  questions: [
    {
      prompt: 'Which layout should we ship in this release?',
      options: [
        { label: 'Ship Option A (Compact Drawer)' },
        { label: 'Ship Option B (Split Metrics)' }
      ],
      recommended: 0
    }
  ]
}

const ASK_EVENT: BotItemEvent = {
  id: 'ask-inline-1',
  kind: 'commented',
  actor: { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-home' },
  data: {
    text: 'Compared two synthetic layout mockups before freezing the release.',
    ask: COMPARISON_ASK,
    images: ATTACHMENTS
  },
  at: AT
}

const CLAMPED_EVENT: BotItemEvent = {
  id: 'plain-inline-1',
  kind: 'commented',
  actor: { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-home' },
  data: {
    text: [
      'Earlier visual check on the compact variant.',
      '',
      '![Option A preview](option-a.png)'
    ].join('\n'),
    images: [ATTACHMENTS[0]!, ATTACHMENTS[2]!]
  },
  at: AT - 10 * 60_000
}

function Frame({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <NativeChatMarkdownImageOwnerContext value={IMAGE_OWNER}>
      <div className="flex flex-col gap-3 bg-sidebar px-4 py-3">{children}</div>
    </NativeChatMarkdownImageOwnerContext>
  )
}

async function settleImages(frame: HTMLElement): Promise<void> {
  const deadline = Date.now() + 2000
  while (Date.now() < deadline) {
    const imgs = [
      ...frame.querySelectorAll<HTMLImageElement>(
        '[data-bot-item-inline-image] img, [data-bot-item-comment-images] img'
      )
    ]
    const pendingPlaceholders = frame.querySelectorAll(
      '[data-bot-item-inline-image] .lucide-image, [data-bot-item-comment-images] .lucide-image'
    ).length
    if (
      imgs.length > 0 &&
      pendingPlaceholders === 0 &&
      imgs.every((img) => img.complete && img.naturalWidth > 0)
    ) {
      break
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

export const needsYouComparison = defineFixture({
  width: 560,
  setup: setupSyntheticImages,
  interact: settleImages,
  render: () => (
    <Frame>
      <BotItemCommentCard
        bot={bot}
        item={item}
        entry={{ event: ASK_EVENT, waiting: true }}
        quickReplies={actions}
      />
    </Frame>
  )
})

export const needsYouComparisonNarrow = defineFixture({
  width: 340,
  setup: setupSyntheticImages,
  interact: settleImages,
  render: () => (
    <Frame>
      <BotItemCommentCard
        bot={bot}
        item={item}
        entry={{ event: ASK_EVENT, waiting: true }}
        quickReplies={actions}
      />
    </Frame>
  )
})

export const clampedComment = defineFixture({
  width: 448,
  setup: setupSyntheticImages,
  interact: settleImages,
  render: () => (
    <Frame>
      <BotItemCommentCard
        bot={bot}
        item={item}
        entry={{ event: CLAMPED_EVENT, waiting: false }}
        latest={false}
      />
    </Frame>
  )
})

export const lightboxOpen = defineFixture({
  width: 720,
  setup: setupSyntheticImages,
  interact: async (frame) => {
    await settleImages(frame)
    const trigger = frame.querySelector<HTMLButtonElement>(
      '[data-bot-item-inline-image] button, [data-bot-item-comment-images] button'
    )
    trigger?.click()
    await new Promise((resolve) => setTimeout(resolve, 400))
  },
  render: () => (
    <Frame>
      <BotItemCommentCard
        bot={bot}
        item={item}
        entry={{ event: ASK_EVENT, waiting: true }}
        quickReplies={actions}
      />
      <div className="h-[360px]" />
    </Frame>
  )
})
