import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { ShortcutStoryPreview } from '../../../../../../shared/shortcut/shortcut-story-preview'
import { ShortcutStoryCard } from './ShortcutStoryCard'

const story: ShortcutStoryPreview = {
  id: 123456,
  title: 'Login redirect drops the return path after SSO',
  url: 'https://app.shortcut.com/acme/story/123456/login-redirect',
  workspaceSlug: 'acme',
  storyType: 'bug',
  stateName: 'In Review',
  stateCategory: 'started',
  archived: false,
  blocked: true,
  owners: ['Ada Lovelace', 'Grace Hopper'],
  epicName: 'Auth revamp',
  labels: ['auth', 'sso', 'regression'],
  estimate: 3,
  tasks: { done: 2, total: 5 },
  pullRequests: [
    {
      title: 'Keep return path across SSO',
      url: 'https://example.test/pr/48',
      number: 48,
      state: 'open'
    },
    { title: 'Add redirect test', url: 'https://example.test/pr/45', number: 45, state: 'merged' }
  ],
  lastComment: {
    author: 'Grace Hopper',
    text: 'Reproduced on staging. The state param is stripped by the proxy; fix is in the PR.',
    createdAt: new Date(Date.now() - 3 * 3600_000).toISOString()
  }
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div className="w-96 rounded-md border border-border bg-popover p-4 text-popover-foreground">
      {children}
    </div>
  )
}

export const full = defineFixture({
  width: 420,
  render: () => (
    <Frame>
      <ShortcutStoryCard story={story} />
    </Frame>
  )
})

export const minimal = defineFixture({
  width: 420,
  render: () => (
    <Frame>
      <ShortcutStoryCard
        story={{
          ...story,
          storyType: 'feature',
          stateName: 'Done',
          stateCategory: 'done',
          owners: [],
          epicName: null,
          labels: [],
          estimate: null,
          tasks: { done: 0, total: 0 },
          pullRequests: [],
          lastComment: null
        }}
      />
    </Frame>
  )
})
