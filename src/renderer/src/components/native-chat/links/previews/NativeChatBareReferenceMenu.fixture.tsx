import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { FIXTURE_REPO, seedWorkspaces } from '@/components/sidebar/worktree-card-slot-fixture-seeds'
import { Toaster } from '@/components/ui/sonner'
import { rememberRepoSlug, repoSlugCacheKey } from '@/lib/workspace/catalog/repo-slug-cache'
import { NativeChatMarkdown } from '../../markdown/NativeChatMarkdown'
import { NativeChatLinkPeekProvider } from './native-chat-link-peek-context'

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

const fixture = (number: number) =>
  defineFixture({
    width: 720,
    store: { repos: [REPO] },
    setup: () => {
      seedWorkspaces([WORKSPACE], Date.now())
      const key = repoSlugCacheKey(REPO)
      if (key) {
        rememberRepoSlug(key, SLUG)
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
      <div className="native-chat-appearance h-96 p-8 pt-48 text-sm text-chat-foreground">
        <NativeChatLinkPeekProvider
          fileLinkContext={{ worktreeId: WORKSPACE.id, runtimeEnvironmentId: null }}
        >
          <NativeChatMarkdown variant="document" content={REPLY} />
        </NativeChatLinkPeekProvider>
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
