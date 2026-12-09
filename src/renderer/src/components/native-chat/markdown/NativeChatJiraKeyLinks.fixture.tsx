import { defineFixture } from '../../../component-fixtures/component-fixture'
import { NativeChatLinkPeekContext } from '../links/previews/native-chat-link-peek-context'
import { NativeChatMarkdown } from './NativeChatMarkdown'

const site = {
  id: 'site-1',
  siteUrl: 'https://acme.atlassian.net',
  email: 'dev@acme.test',
  displayName: 'Acme',
  accountId: 'account-1'
}

const connected = {
  githubRepo: null,
  githubRoutingAuthorityKey: null,
  jira: { sites: [site], keySites: new Map([['ABC', site.siteUrl]]) },
  webPreviews: { runtimeEnvironmentId: null }
}

const unconnected = { ...connected, jira: null }

const CONTENT =
  'ABC-123 is done, but ABC-456 still fails. `ABC-789` stays code, and UTF-8 and SHA-256 stay plain.'

function Chat({ jira }: { jira: boolean }) {
  return (
    <NativeChatLinkPeekContext.Provider value={jira ? connected : unconnected}>
      <div className="native-chat-appearance h-56 p-8 text-sm text-chat-foreground">
        <NativeChatMarkdown variant="document" content={CONTENT} />
      </div>
    </NativeChatLinkPeekContext.Provider>
  )
}

export const plain = defineFixture({ width: 560, render: () => <Chat jira={false} /> })

export const linked = defineFixture({ width: 560, render: () => <Chat jira /> })

export const summary = defineFixture({
  width: 560,
  setup: () => {
    window.api.jira.lookupIssueSummary = async ({ key }) =>
      ({
        id: '10001',
        key,
        siteId: site.id,
        title: 'Fix login timeout on slow networks',
        url: `${site.siteUrl}/browse/${key}`,
        project: { id: '1', key: 'ABC', name: 'Acme' },
        issueType: { id: '1', name: 'Bug' },
        status: {
          id: '3',
          name: 'In Progress',
          categoryKey: 'indeterminate',
          categoryName: 'In Progress'
        },
        labels: [],
        updatedAt: '2026-01-01T00:00:00.000Z',
        createdAt: '2026-01-01T00:00:00.000Z'
      }) satisfies Awaited<ReturnType<typeof window.api.jira.lookupIssueSummary>>
  },
  render: () => <Chat jira />,
  interact: async (frame) => {
    const link = frame.querySelector('a')
    if (!link) {
      throw new Error('Missing Jira link')
    }
    link.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
    link.focus()
    await new Promise((resolve) => setTimeout(resolve, 800))
  }
})
