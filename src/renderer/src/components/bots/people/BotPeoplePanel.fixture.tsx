// A shared agent's People tab as the owner and as a teammate see it: the same panel, the teammate's
// with the people by name only and no way to ask or remove anyone.
import { useAppStore } from '@/store'
import { publishBots, setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import {
  compatibilityEntry,
  runtimeCompatibilityChecks
} from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import type { Bot } from '../../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import BotPeoplePanel from './BotPeoplePanel'

const now = Date.now()
const SHARED_HOST = 'shared-cos'

const share = (accountId: string, name: string, accepted = true) => ({
  kind: 'account' as const,
  shareId: `share-${accountId}`,
  accountId,
  name,
  email: `${name.split(' ')[0]!.toLowerCase()}@globex.co`,
  addedAt: now,
  ...(accepted ? { acceptedAt: now } : {})
})

const ownersCopy: Bot = {
  ...fixtureCos,
  shares: [
    share('acct-priya', 'Priya Shah'),
    share('acct-ben', 'Ben Cole'),
    share('acct-ana', 'Ana Ruiz', false),
    { kind: 'invite', shareId: 'share-dan', email: 'dan@globex.co', addedAt: now, emailedAt: now }
  ]
}

// Priya's copy, as the agent's host names its people to her.
const priyasCopy: Bot = stampBotHost(`runtime:${SHARED_HOST}`, {
  ...fixtureCos,
  shareViewer: {
    accountId: 'acct-priya',
    ownerName: 'Sam Lee',
    teammates: [
      { accountId: 'acct-priya', name: 'Priya Shah', joined: true },
      { accountId: 'acct-ben', name: 'Ben Cole', joined: true },
      { accountId: 'acct-ana', name: 'Ana Ruiz' }
    ]
  }
})

function showPanelOf(bot: Bot, hostId: ExecutionHostId): void {
  stubBots(hostId === 'local' ? [bot] : [])
  if (hostId !== 'local') {
    // The teammate's computer lists the agent from its host, as a shared agent's catalog does.
    setBotHostListing({
      hosts: [
        { hostId: 'local', state: 'live' },
        { hostId, state: 'live' }
      ],
      updateNeeded: []
    })
    publishBots([bot], undefined, hostId)
    // The agent's host answers its chat list (none yet) and holds the tab watches open.
    Reflect.set(window.api, 'runtimeEnvironments', {
      ...window.api.runtimeEnvironments,
      call: async (request: { method: string }) =>
        request.method === 'bots.chatTree'
          ? { ok: true, result: { chats: [], workspaceChats: {} }, _meta: { runtimeId: 'r' } }
          : { ok: false, error: { code: 'method_not_found', message: request.method } },
      subscribe: async () => ({ unsubscribe: () => {}, sendBinary: () => false })
    })
  }
  // The agent's host says it lets one teammate act in another's workspace.
  const status = createCompatibleRuntimeStatusResponse().result
  runtimeCompatibilityChecks.set(SHARED_HOST, compatibilityEntry(status))
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  useAppStore.setState({
    folderWorkspaces: [
      makeFolderWorkspace({
        id: bot.folderWorkspaceId,
        name: bot.name,
        folderPath: '/Users/sam/.orca/bots/cos',
        executionHostId: hostId
      })
    ]
  })
  useAppStore.getState().setActiveWorktree(home, hostId)
}

const panel = (): React.JSX.Element => (
  <ConfirmationDialogProvider>
    <div className="flex h-[420px] flex-col bg-sidebar">
      <BotPeoplePanel />
    </div>
  </ConfirmationDialogProvider>
)

export const owner = defineFixture({
  width: 320,
  setup: () => showPanelOf(ownersCopy, 'local'),
  render: panel
})

export const teammate = defineFixture({
  width: 320,
  setup: () => showPanelOf(priyasCopy, `runtime:${SHARED_HOST}`),
  render: panel
})
