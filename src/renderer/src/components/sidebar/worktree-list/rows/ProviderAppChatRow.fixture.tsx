import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { ProviderAppChat } from '../../../../../../shared/ai-vault/contracts/provider-app-chat-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { ProviderAppChatRow } from './ProviderAppChatRow'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the row reads only id and path, and only on click.
const REPO = { id: 'demo', path: '/repos/demo', displayName: 'demo' } as Repo

const CHATS: [ProviderAppChat['agent'], string, number][] = [
  ['claude', 'Plan the onboarding redesign', 0],
  ['claude', 'Build the settings page', 1],
  ['codex', 'Migrate the build to Vite', 0],
  ['claude', 'Investigate slow startup', 0],
  ['claude', 'Fix flaky upload test', 1],
  ['claude', 'Release notes for 2.4', 0]
]

function Rows(): React.JSX.Element {
  return (
    <div className="bg-sidebar py-1">
      {CHATS.map(([agent, title, depth], index) => (
        <div key={title} className="px-2">
          <ProviderAppChatRow
            row={{
              type: 'provider-app-chat',
              key: `demo:${index}`,
              repo: REPO,
              depth,
              chat: {
                agent,
                sessionId: `s${index}`,
                appChatId: `a${index}`,
                parentAppChatId: depth ? `a${index - 1}` : null,
                title,
                folder: REPO.path,
                updatedAt: 0,
                pinned: false
              }
            }}
          />
        </div>
      ))}
    </div>
  )
}

export const appChats = defineFixture({ width: 300, render: () => <Rows /> })
