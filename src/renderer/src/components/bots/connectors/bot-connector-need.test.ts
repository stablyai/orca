import { expect, it } from 'vitest'
import { translate } from '@/i18n/i18n'
import type { BotOwnTool, BotToolProblem } from '#shared/bot-tools'
import { gitHubCardFace } from '../github/bot-github-card-face'
import { connectorNeed } from './bot-connector-need'

const needOf = (tool: Partial<BotOwnTool>, problem?: BotToolProblem, failure?: string): string => {
  const own: BotOwnTool = {
    name: 'trail-map',
    detail: 'https://trail-map.example/mcp',
    remote: false,
    ...tool
  }
  return connectorNeed(
    {
      kind: 'app',
      key: 'app:trail-map',
      title: { service: 'Trail map', name: null },
      needsOwner: true,
      tool: own,
      app: null,
      problem
    },
    translate,
    { active: false, failure, hostName: 'Desk' }
  )
}

it('names a missing credential, and keeps Won’t start for a host that gives no reason', () => {
  expect(needOf({}, { kind: 'failed', reason: 'lost-login', detail: 'host words' })).toBe(
    'Saved sign-in or key is missing'
  )
  expect(needOf({}, { kind: 'failed', detail: 'spawn ENOENT' })).toBe('Won’t start')
})

it('asks for an update, not another sign-in, once an older computer could not sign in', () => {
  const lost = { signIn: { state: 'lost' } } as const
  expect(needOf(lost)).toBe('Sign in again')
  expect(needOf(lost, undefined, 'needs-update')).toBe('Update Orca on Desk')
})

it('says an IP allow list blocks GitHub, not that Orca is not installed', () => {
  const label = (ipAllowListBlocked: boolean) =>
    gitHubCardFace(
      {
        status: 'ready',
        github: {
          account: { userId: '1', login: 'maya' },
          installUrl: 'https://github.example/install',
          installations: [],
          ipAllowListBlocked,
          defaultBotId: null
        }
      },
      null
    ).status?.label
  expect(label(true)).toBe('Blocked by IP allow list')
  expect(label(false)).toBe('Orca not installed')
})
