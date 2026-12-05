import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { Bot } from '../../../../../shared/bot-types'
import { GitHubReposPicker } from './GitHubRepoChoice'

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
  github: { repos: [{ fullName: 'acme/web' }, { fullName: 'acme/web-docs' }] },
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}
const reachable = {
  listed: ['acme/web', 'acme/api', 'acme/web-docs', 'acme/infra'],
  wholeOrgs: ['dana-lee']
}

export const onlyThese = defineFixture({
  width: 480,
  render: () => <GitHubReposPicker bot={bot} reachable={reachable} onClose={() => {}} />
})
export const allRepos = defineFixture({
  width: 480,
  render: () => (
    <GitHubReposPicker bot={{ ...bot, github: {} }} reachable={reachable} onClose={() => {}} />
  )
})
