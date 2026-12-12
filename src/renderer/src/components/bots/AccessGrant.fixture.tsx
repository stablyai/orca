import React from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { Button } from '../ui/button'
import { useAppStore } from '@/store'
import { publishBots, setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { refreshAccessRequests } from '@/lib/bot-access-requests'
import { useHostBots } from '@/lib/bot-catalog'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { BotWhoCanAskInsetList } from './BotWhoCanAskInsetList'
import type { ConnectorAccessRequest } from '../../../../shared/connector-bot-access-contract'
import { botMemberSource, type Bot } from '../../../../shared/bot-types'
import { BotAccessDecide, BotUpdate } from '../../../../shared/rpc-contract/bots-lifecycle-params'
import { grantAccessRequest } from '../../../../shared/bots/bot-access-request'
import { applyBotUpdates } from '../../../../shared/rpc-contract/bots-params'
import { BotWhoCanAskList, type BotWhoCanAskService } from './BotWhoCanAskList'
import { useConfirmBotAccess } from './bot-access-confirm'

const HOST = 'runtime:access-example'
const remote = stampBotHost(HOST, {
  id: 'access-example',
  name: 'Helper',
  hostId: 'local',
  folder: 'helper',
  folderWorkspaceId: 'access-example-home',
  agent: 'claude',
  avatar: null,
  paused: false,
  permissionMode: 'ask',
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: { appId: 'A1', teamId: 'T1' },
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
})
const service: BotWhoCanAskService = {
  listed: () => [],
  stamp: { source: 'slack' },
  max: 200,
  search: async () => ({ ok: true, value: { members: [], complete: true } }),
  errorMessage: () => 'Unavailable',
  searchPlaceholder: 'Search people in Acme',
  peopleHeading: 'People in Acme',
  noMatch: () => ({ title: 'No matching people', detail: '' }),
  ownerId: 'U-owner',
  ownerName: 'Alex Morgan',
  kind: 'slack',
  connector: 'Slack',
  workspace: 'Acme',
  outsiders: 'Ask the owner for access.',
  notYet: 'Connect Slack',
  accessRequests: null
}
function setup(requests: ConnectorAccessRequest[] = []): void {
  setBotHostListing({ hosts: [{ hostId: HOST, state: 'live' }], updateNeeded: [] })
  publishBots([remote], undefined, HOST)
  const status = {
    ...createCompatibleRuntimeStatusResponse('access-example').result,
    machineName: 'Atlas Server'
  }
  useAppStore
    .getState()
    .setRuntimeEnvironments([
      publicRuntimeEnvironment({ id: 'access-example', name: 'Orca Server', pairingRevision: 1 })
    ])
  useAppStore.getState().applyRuntimeHostStatusSnapshot({
    environmentId: 'access-example',
    pairingRevision: 1,
    sequence: 1,
    checkedAt: 1,
    verification: 'verified',
    transport: 'ready',
    status
  })
  const results: Record<string, unknown> = {
    'status.get': status,
    'orcaAccount.status': {
      state: 'signed-in',
      displayName: 'Alex Morgan',
      email: 'alex@example.test',
      storage: { kind: 'os-keychain' }
    },
    'google.status': { client: null, accounts: [], bots: [] },
    'bots.access.list': { ok: true, value: requests }
  }
  // The host's copy of the bot: a confirmed Add people saves to it, and later reads see it.
  let hosted: Bot = { ...remote, hostId: 'local' }
  const answer = (method: string, params: unknown): unknown => {
    if (method === 'bots.update') {
      const update = BotUpdate.safeParse(params)
      if (update.success) {
        hosted = applyBotUpdates(hosted, update.data.updates)
      }
      return { bot: hosted }
    }
    if (method === 'bots.access.decide') {
      // As the host does: a grant saves the requester as a member; a decline adds nobody.
      const decide = BotAccessDecide.safeParse(params)
      const request = decide.success
        ? requests.find((entry) => entry.requestId === decide.data.requestId)
        : undefined
      const grant =
        request && decide.success && decide.data.decision === 'granted'
          ? grantAccessRequest(hosted, request)
          : null
      if (grant?.kind === 'add') {
        hosted = { ...hosted, members: grant.members }
      }
      return { ok: true }
    }
    return method === 'bots.list' ? { bots: [hosted] } : (results[method] ?? {})
  }
  window.api.runtimeEnvironments.call = async ({ method, params }) => ({
    id: 'access-example',
    ok: true,
    _meta: { runtimeId: 'access-example' },
    result: answer(method, params)
  })
}
function OpenConfirm(): React.JSX.Element {
  const confirm = useConfirmBotAccess()
  return (
    <Button
      onClick={() =>
        void confirm({
          botName: remote.name,
          people: [{ id: 'U-dana', name: 'Dana Kim', identity: '@dana' }],
          connector: 'Slack',
          workspace: 'Acme',
          details: { bot: remote, connector: 'slack' }
        })
      }
    >
      Add people
    </Button>
  )
}
export const remoteWarning = defineFixture({
  width: 390,
  setup,
  render: () => (
    <ConfirmationDialogProvider>
      <div className="bg-sidebar p-3 text-sidebar-foreground">
        <BotWhoCanAskInsetList bot={remote} service={service} />
      </div>
    </ConfirmationDialogProvider>
  )
})
export const remoteConfirm = defineFixture({
  width: 900,
  setup,
  render: () => (
    <ConfirmationDialogProvider>
      <div className="min-h-[640px]">
        <OpenConfirm />
      </div>
    </ConfirmationDialogProvider>
  ),
  interact: async (frame) => {
    const trigger = frame.querySelector('button')
    if (!trigger) {
      throw new Error('Access trigger missing')
    }
    trigger.click()
  }
})

const walkthroughService: BotWhoCanAskService = {
  ...service,
  listed: (members) => members.filter((member) => botMemberSource(member) === 'slack'),
  stamp: { source: 'slack', workspaceId: 'T1' },
  search: async () => ({
    ok: true,
    value: { members: [{ id: 'U-riley', name: 'Riley Chen' }], complete: true }
  }),
  accessRequests: { source: 'slack', workspaceId: 'T1' }
}

// Read from the host's listing, as the app does, so a saved Add people shows up.
function HostedList({ List }: { List: typeof BotWhoCanAskInsetList }): React.JSX.Element {
  const bot = useHostBots(HOST).find((entry) => entry.id === remote.id) ?? remote
  return <List bot={bot} service={walkthroughService} />
}

// A reused page keeps answered request IDs, so each setup seeds new ones.
let focusSeed = 0

function accessFocusFixture(List: typeof BotWhoCanAskInsetList): ReturnType<typeof defineFixture> {
  return defineFixture({
    width: 390,
    setup: () => {
      const now = Date.now()
      const seed = ++focusSeed
      const people = [
        { id: 'U-dana', name: 'Dana Kim', handle: 'dana', detail: '' },
        { id: 'U-morgan', name: 'Morgan Park', handle: 'morgan', detail: '' }
      ]
      setup(
        people.map((requester) => ({
          requestId: `focus-walkthrough-${seed}-${requester.id}`,
          botId: remote.id,
          source: 'slack',
          workspaceId: 'T1',
          workspaceName: 'Acme',
          requester,
          createdAt: now - 60_000,
          expiresAt: now + 60_000
        }))
      )
    },
    render: () => (
      <ConfirmationDialogProvider>
        <div className="bg-sidebar p-3 text-sidebar-foreground">
          <HostedList List={List} />
        </div>
      </ConfirmationDialogProvider>
    ),
    interact: refreshAccessRequests
  })
}

export const insetAccessFocus = accessFocusFixture(BotWhoCanAskInsetList)
export const accessFocus = accessFocusFixture(BotWhoCanAskList)
