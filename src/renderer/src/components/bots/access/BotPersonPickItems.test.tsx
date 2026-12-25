// @vitest-environment happy-dom
// Emails tell apart people of one name, and only on the owner's copy: a teammate never sees one.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { offerTeamSharing } from '@/runtime/hosts/shared-bot-hosts/team-sharing-offered.test-fixture'
import type { Bot } from '../../../../../shared/bot-types'
import { useBotPeoplePick } from './BotPersonPickItems'

const signIn = vi.hoisted((): { account: object | null } => ({ account: null }))
vi.mock('@/lib/bot-host-orca-account', () => ({ useBotHostOrcaAccount: () => signIn.account }))

const share = (accountId: string, name: string | undefined, email: string) => ({
  kind: 'account' as const,
  shareId: `share-${accountId}`,
  accountId,
  name,
  email,
  addedAt: 1,
  acceptedAt: 2
})
const bot: Bot = {
  id: 'agent-1',
  name: 'Harbor',
  hostId: 'local',
  folder: 'harbor',
  folderWorkspaceId: 'home-1',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}
const shares = [
  share('a', ' Mira Stone ', 'mira@second.example'),
  share('b', 'Robin Vale', 'robin@example.com'),
  share('c', undefined, 'theo@example.com')
]

let stop = (): void => {}
afterEach(() => {
  cleanup()
  stop()
})

async function listed(shown: Bot): Promise<(string | undefined)[][]> {
  stop = (await act(async () => offerTeamSharing())).stop
  const { result } = renderHook(() => useBotPeoplePick(shown))
  return (result.current ?? []).map(({ label, email }) => [label, email])
}

it('gives the owner the emails of people with one shown name, and of no one else', async () => {
  signIn.account = { state: 'signed-in', displayName: 'Mira Stone', email: 'mira@example.com' }
  expect(await listed({ ...bot, shares })).toEqual([
    ['Mira Stone (you)', 'mira@example.com'],
    ['Mira Stone', 'mira@second.example'],
    ['Robin Vale', undefined],
    ['theo@example.com', undefined]
  ])
})

it('shows the name alone for one whose email is unknown', async () => {
  signIn.account = { state: 'signed-in', displayName: 'Mira Stone' }
  expect((await listed({ ...bot, shares })).slice(0, 2)).toEqual([
    ['Mira Stone (you)', undefined],
    ['Mira Stone', 'mira@second.example']
  ])
})

it('gives a teammate no email, whatever this computer knows', async () => {
  signIn.account = { state: 'signed-in', displayName: 'Mira Stone', email: 'mira@example.com' }
  const teammates = [
    { accountId: 'a', name: 'Mira Stone' },
    { accountId: 'b', name: 'Mira Stone' }
  ]
  const shareViewer = { accountId: 'a', ownerName: 'Mira Stone', teammates }
  expect(await listed({ ...bot, shares, shareViewer })).toEqual([
    ['Mira Stone (you)', undefined],
    ['Mira Stone', undefined],
    ['Mira Stone', undefined]
  ])
})
