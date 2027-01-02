import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { answerWebLinkPreviews } from '@/component-fixtures/fixture-web-link-previews'
import { FIXTURE_REPO, seedWorkspaces } from '@/components/sidebar/worktree-card-slot-fixture-seeds'
import { Toaster } from '@/components/ui/sonner'
import { cn } from '@/lib/class-names'
import { rememberRepoSlug, repoSlugCacheKey } from '@/lib/workspace/catalog/repo-slug-cache'
import { NativeChatMarkdownImageOwnerContext } from '@/components/native-chat/media/images/native-chat-markdown-image-owner'
import { NativeChatMarkdown } from '../../markdown/NativeChatMarkdown'
import {
  NativeChatLinkPeekContext,
  NativeChatLinkPeekProvider
} from './native-chat-link-peek-context'

const REPO = { ...FIXTURE_REPO, issueSourcePreference: 'origin' as const }
const WORKSPACE = { id: `${REPO.id}::/repo/orca/checkout`, name: 'checkout', agents: [] }
const SLUG = 'example-shop/checkout-platform-shared-components'
const MERGED = 1207
const LOADING = 1300

const REPLY = [
  `PR #${MERGED} keeps the cart, #11854 is in another repo and #${LOADING} is slow.`,
  `${SLUG}#${MERGED} and [#${MERGED}](https://github.com/${SLUG}/issues/${MERGED}) were linked on purpose.`,
  `<a href="https://github.com/${SLUG}/issues/${MERGED}" data-github-ref="bare">#${MERGED}</a> is raw HTML.`
].join('\n\n')

const FORK_PEEK = {
  githubRepo: {
    repo: REPO,
    identityKeys: [SLUG],
    referenceRepo: { owner: 'upstream-org', repo: 'checkout' }
  },
  githubRoutingAuthorityKey: null,
  webPreviews: { runtimeEnvironmentId: null }
}

const HERO_IMAGE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 191 100"><rect width="191" height="100" fill="#24292f"/></svg>')}`

/** `isFork`: a fork whose upstream GitHub can't answer for, so the card shows the web page instead. */
const fixture = (number: number, isFork = false) =>
  defineFixture({
    width: 720,
    store: { repos: [REPO] },
    setup: () => {
      seedWorkspaces([WORKSPACE], Date.now())
      const key = repoSlugCacheKey(REPO)
      if (key) {
        rememberRepoSlug(key, SLUG)
      }
      if (isFork) {
        answerWebLinkPreviews({
          url: 'https://github.com/upstream-org/checkout',
          title: 'Cart total is wrong after a refund',
          description: 'Issue in upstream-org/checkout',
          siteName: 'GitHub',
          imageDataUrl: HERO_IMAGE,
          faviconDataUrl: null
        })
      }
      window.api.gh.workItemByOwnerRepo = async (args) => {
        if (args.number === LOADING) {
          return new Promise<never>(() => {})
        }
        return args.number === MERGED
          ? {
              id: `pr-${MERGED}`,
              type: 'pr',
              number: MERGED,
              title:
                'Bump the icon package to 9.4 and rebuild every screen that uses any of its icons',
              state: 'merged',
              url: `https://github.com/${SLUG}/pull/${MERGED}`,
              labels: [],
              updatedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
              author: 'sam-dev',
              // Never load a real account's picture.
              authorAvatarUrl: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>',
              additions: 1204,
              deletions: 318
            }
          : null
      }
    },
    render: () => (
      <div
        className={cn(
          'native-chat-appearance h-96 p-8 pt-48 text-sm text-chat-foreground',
          isFork && 'h-120 pt-88'
        )}
      >
        {isFork ? (
          <NativeChatLinkPeekContext value={FORK_PEEK}>
            <NativeChatMarkdown variant="document" content={REPLY} />
          </NativeChatLinkPeekContext>
        ) : (
          <NativeChatLinkPeekProvider
            fileLinkContext={{ worktreeId: WORKSPACE.id, runtimeEnvironmentId: null }}
          >
            <NativeChatMarkdown variant="document" content={REPLY} />
          </NativeChatLinkPeekProvider>
        )}
        <Toaster />
      </div>
    ),
    interact: async (frame) => {
      const link = [...frame.querySelectorAll('a')].find((a) => a.textContent === `#${number}`)
      if (!link) {
        throw new Error('Missing bare reference')
      }
      link.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
      await new Promise((resolve) => setTimeout(resolve, 700))
    }
  })

export const loaded = fixture(MERGED)
export const missing = fixture(11854)
export const loading = fixture(LOADING)
export const fork = fixture(11854, true)

const DIAGRAM = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='

export const replyLinks = defineFixture({
  width: 560,
  render: () => (
    <NativeChatLinkPeekContext value={FORK_PEEK}>
      <NativeChatMarkdownImageOwnerContext
        value={{ fileLinkContext: null, runtimeContext: null, isVisible: true, sessionId: 'reply' }}
      >
        <NativeChatMarkdown
          variant="document"
          content={`See #123 and [**bold** and plain](https://example.com/docs).\n\n[![Diagram](${DIAGRAM})](https://example.com/build)`}
        />
      </NativeChatMarkdownImageOwnerContext>
    </NativeChatLinkPeekContext>
  )
})
