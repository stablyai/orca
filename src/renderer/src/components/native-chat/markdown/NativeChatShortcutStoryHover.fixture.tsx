import { defineFixture } from '../../../component-fixtures/component-fixture'
import { setShortcutConnected } from '@/lib/shortcut/shortcut-connection-store'
import type { ShortcutStoryPreviewResult } from '../../../../../shared/shortcut/shortcut-story-preview'
import { NativeChatMarkdown } from './NativeChatMarkdown'
import { NativeChatLinkPeekContext } from '../links/previews/native-chat-link-peek-context'

const story: ShortcutStoryPreviewResult = {
  kind: 'story',
  story: {
    id: 123456,
    title: 'Login redirect drops the return path after SSO',
    url: 'https://app.shortcut.com/acme/story/123456/login-redirect',
    workspaceSlug: 'acme',
    storyType: 'bug',
    stateName: 'In Review',
    stateCategory: 'started',
    archived: false,
    blocked: true,
    owners: ['Ada Lovelace'],
    epicName: 'Auth revamp',
    labels: ['auth', 'sso'],
    estimate: 3,
    tasks: { done: 2, total: 3 },
    pullRequests: [
      { title: 'Keep return path', url: 'https://example.test/pr/48', number: 48, state: 'open' }
    ],
    lastComment: {
      author: 'Grace Hopper',
      text: 'Reproduced on staging.',
      createdAt: new Date().toISOString()
    }
  }
}

const NO_PREVIEWS = { githubRepo: null, githubRoutingAuthorityKey: null, webPreviews: null }

const CONTENT =
  'Picking this up: [the story](https://app.shortcut.com/acme/story/123456/login-redirect) and also SC-123456 in prose, plus `SC-123456` in code.'

function Chat() {
  return (
    <NativeChatLinkPeekContext.Provider value={NO_PREVIEWS}>
      <div className="native-chat-appearance h-[28rem] p-8 pt-80 text-sm text-chat-foreground">
        <NativeChatMarkdown content={CONTENT} variant="document" />
      </div>
    </NativeChatLinkPeekContext.Provider>
  )
}

async function hoverFirst(frame: HTMLElement, selector: string): Promise<void> {
  const el = frame.querySelector(selector)
  if (!el) {
    throw new Error(`Missing ${selector}`)
  }
  el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
  await new Promise((resolve) => setTimeout(resolve, 700))
}

export const linkConnected = defineFixture({
  width: 640,
  setup: () => {
    window.api.shortcut = {
      status: async () => ({ connected: true }),
      connect: async () => ({ ok: true }),
      disconnect: async () => {},
      getStoryPreview: async () => story
    }
    setShortcutConnected(true)
  },
  render: () => <Chat />,
  interact: (frame) => hoverFirst(frame, 'a[href*="shortcut.com"]')
})

export const bareIdConnected = defineFixture({
  width: 640,
  setup: linkConnected.setup,
  render: () => <Chat />,
  interact: (frame) => hoverFirst(frame, 'span.cursor-help')
})

export const linkNoToken = defineFixture({
  width: 640,
  setup: () => {
    window.api.shortcut = {
      status: async () => ({ connected: false }),
      connect: async () => ({ ok: true }),
      disconnect: async () => {},
      getStoryPreview: async () => ({ kind: 'not-connected' })
    }
    setShortcutConnected(false)
  },
  render: () => <Chat />,
  interact: (frame) => hoverFirst(frame, 'a[href*="shortcut.com"]')
})
