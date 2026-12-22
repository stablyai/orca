import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { ClaudeManagedAccount } from '../../../../../shared/agent-accounts/managed-account-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { NativeChatClaudeAccountPicker, NewClaudeChat } from './NativeChatClaudeAccountPicker'

const repo: Repo = {
  id: 'acme-billing',
  path: '/preview/acme-billing',
  displayName: 'acme-billing',
  badgeColor: '',
  addedAt: 1,
  kind: 'git',
  executionHostId: 'local'
}
const account = (id: string, email: string, organizationName: string): ClaudeManagedAccount => ({
  id,
  email,
  organizationName,
  managedAuthPath: '',
  authMethod: 'subscription-oauth',
  createdAt: 1,
  updatedAt: 1,
  lastAuthenticatedAt: 1
})
const settings = (claudeAccountByProject: Record<string, string>) => ({
  ...getDefaultSettings('/preview'),
  claudeManagedAccounts: [
    account('personal', 'sam@example.com', 'Personal'),
    account('business', 'sam@acme.example', 'Acme Inc')
  ],
  activeClaudeManagedAccountId: 'personal',
  claudeAccountByProject
})
const picker = (
  <div className="flex h-72 items-end p-3">
    <NewClaudeChat.Provider value={`${repo.id}::${repo.path}`}>
      <NativeChatClaudeAccountPicker />
    </NewClaudeChat.Provider>
  </div>
)
const open = async (frame: HTMLElement): Promise<void> => {
  const trigger = frame.querySelector<HTMLElement>('[data-claude-account-picker]')
  trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
}

export const followsSelection = defineFixture({
  width: 360,
  store: { repos: [repo], settings: settings({}) },
  render: () => picker,
  interact: open
})

export const projectAccount = defineFixture({
  width: 360,
  store: { repos: [repo], settings: settings({ [repo.id]: 'business' }) },
  render: () => picker,
  interact: open
})

export const accountRemoved = defineFixture({
  width: 360,
  store: { repos: [repo], settings: settings({ [repo.id]: 'former-employer' }) },
  render: () => picker,
  interact: open
})
