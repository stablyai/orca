import { defineFixture } from '../../component-fixtures/component-fixture'
import type { Bot } from '../../../../shared/bot-types'
import { GitHubReposOfferCard } from './NativeChatGitHubReposOffer'

const bot: Bot = {
  id: 'bot-web',
  name: 'Web bot',
  hostId: 'local',
  folder: 'web',
  folderWorkspaceId: 'fw-web',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: {},
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}
const repos = ['acme/web', 'acme/web-docs']
const card = (over: Partial<Bot>) => (
  <GitHubReposOfferCard
    bot={{ ...bot, ...over }}
    repos={repos}
    takesChoice
    saving={false}
    onConnect={() => {}}
    onChoose={() => {}}
  />
)

export const asked = defineFixture({ width: 520, render: () => card({}) })
export const chosen = defineFixture({
  width: 520,
  render: () => card({ github: { repos: repos.map((fullName) => ({ fullName })) } })
})
export const addsToLimited = defineFixture({
  width: 520,
  render: () => card({ github: { repos: [{ fullName: 'acme/api' }] } })
})
export const notConnected = defineFixture({ width: 520, render: () => card({ github: null }) })
