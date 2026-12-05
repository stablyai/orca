import { useState } from 'react'
import { BotGroupMembersDialog } from './BotGroupMembersDialog'
import { HandToBotFlow } from './hand-to-bot/HandToBotFlow'
import { openHandToBot, useHandToBotRequest } from './hand-to-bot/hand-to-bot-open'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { Button } from '../ui/button'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots, stubServerBots } from '../../component-fixtures/fixture-bots'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { mascotAvatar, type BotMascotId } from '../../../../shared/bot-avatar'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { Bot } from '../../../../shared/bot-types'

const names = [
  'Aster',
  'Bracken',
  'Cedar',
  'Dune',
  'Ember',
  'Fern',
  'Grove',
  'Harbor',
  'Iris',
  'Juniper',
  'Kestrel',
  'Lark',
  'Maple',
  'Nectar',
  'Orchard',
  'Pine',
  'Quartz',
  'Reed',
  'Spruce',
  'Thistle'
]
const mascots: BotMascotId[] = ['K2', 'H1', 'B1', 'F1']
const bots: Bot[] = names.map((name, index) => ({
  id: name.toLowerCase(),
  name,
  hostId: 'local',
  folder: name.toLowerCase(),
  folderWorkspaceId: `fw-${index}`,
  agent: 'claude',
  avatar: mascotAvatar(mascots[index % mascots.length]!),
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  sidebarOrder: index,
  createdAt: 1,
  updatedAt: 1
}))
const purposes = {
  aster: 'Checks release notes',
  bracken: 'Organizes plans and prepares a weekly summary for the diagrams workshop',
  cedar: 'Maintains the project glossary'
}
const remoteId = 'north-station'
const hostId = 'runtime:north-station'
const environment = {
  id: remoteId,
  name: 'North station',
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  runtimeId: null,
  endpoints: [],
  preferredEndpointId: remoteId
}

const existingGroup: BotGroup = {
  id: 'crew',
  name: 'Crew',
  hostId: 'local',
  revision: 1,
  folder: 'group-crew',
  folderWorkspaceId: 'fw-group',
  createdAt: 1,
  members: [
    { botId: 'aster', sessionId: 's-aster' },
    { botId: 'bracken', sessionId: 's-bracken' }
  ],
  replyMode: { kind: 'mentions' }
}

function Group({ manage }: { manage?: boolean }): React.JSX.Element {
  const [open, setOpen] = useState(true)
  return (
    <ConfirmationDialogProvider>
      {open ? (
        <BotGroupMembersDialog
          group={manage ? existingGroup : undefined}
          onClose={() => setOpen(false)}
        />
      ) : (
        <Button onClick={() => setOpen(true)}>{manage ? 'Manage members' : 'New group'}</Button>
      )}
    </ConfirmationDialogProvider>
  )
}

function group(count: number, opts: { mixed?: boolean; manage?: boolean } = {}) {
  const { mixed = false, manage = false } = opts
  return defineFixture({
    width: 560,
    store: mixed
      ? {
          runtimeEnvironments: [environment],
          runtimeStatusByEnvironmentId: new Map([
            [
              remoteId,
              { status: createCompatibleRuntimeStatusResponse(remoteId).result, checkedAt: 1 }
            ]
          ])
        }
      : {},
    setup: () => {
      const local = bots.slice(0, mixed ? 4 : count)
      stubBots(local, purposes)
      if (mixed) {
        const remote = bots.slice(4, count)
        setBotHostListing({
          hosts: [
            { hostId: 'local', state: 'live' },
            { hostId, state: 'live' }
          ],
          updateNeeded: []
        })
        publishBots(remote, { threadReplies: false, webhooks: undefined }, hostId)
        stubServerBots({ [remoteId]: remote }, {}, purposes)
      }
    },
    render: () => <Group manage={manage} />
  })
}

const worktree = makeWorktree({
  id: 'sample::/sandbox/ridge',
  repoId: 'sample',
  path: '/sandbox/ridge',
  displayName: 'Ridge'
})

function HandToBot(): React.JSX.Element {
  const request = useHandToBotRequest()
  return request ? (
    <HandToBotFlow request={request} />
  ) : (
    <Button onClick={() => openHandToBot(worktree)}>Hand to bot</Button>
  )
}

export const newGroupSix = group(6)
export const newGroupSeven = group(7)
export const newGroupMixed = group(8, { mixed: true })
export const newGroupMany = group(20)
export const manageMembersMany = group(20, { manage: true })
export const handToBotMany = defineFixture({
  width: 560,
  store: {
    worktreesByRepo: { sample: [worktree] },
    folderWorkspaces: [makeFolderWorkspace({ id: 'fw-0', folderPath: '/sandbox/aster' })],
    workspaceLineageByChildKey: {
      'worktree:sample::/sandbox/ridge': {
        childWorkspaceKey: 'worktree:sample::/sandbox/ridge',
        parentWorkspaceKey: 'folder:fw-0',
        origin: 'orchestration',
        capture: { source: 'orchestration-context', confidence: 'explicit' },
        createdAt: 1
      }
    }
  },
  setup: () => {
    stubBots(bots, purposes)
    openHandToBot(worktree)
  },
  render: () => <HandToBot />
})
