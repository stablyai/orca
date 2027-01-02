import { expect, it, vi } from 'vitest'
import type { Translate } from '../../i18n/mobile-i18n'
import { triage } from '../send-to-bot/task-bot.test-fixture'
import type { PhoneConnectorSources } from './connector-entry-rows'
import { phoneConnectorNeeds } from './phone-connector-needs'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
// The rows' drawing and the reads' hooks, which this list never reaches.
vi.mock('lucide-react-native', () => ({ Blocks: null }))
vi.mock('../../components/icons/AppLogo', () => ({}))
vi.mock('../../components/list/ListGroup', () => ({}))
vi.mock('../core/MobileBotTextButton', () => ({}))
vi.mock('../tools/MobileBotToolsPage', () => ({}))
vi.mock('./MobileConnectorSourceIcon', () => ({}))
vi.mock('../../session/native-chat/transcript/bot-cards/mobile-composio-store', () => ({}))
vi.mock('../tools/use-bot-tools-page', () => ({}))
vi.mock('./phone-google-accounts', () => ({}))
vi.mock('./use-phone-bot-slack', () => ({}))
vi.mock('./use-phone-connector-account', () => ({}))

const t: Translate = (_key, fallback) => fallback
const needsOf = (sources: Partial<PhoneConnectorSources>): string[] =>
  phoneConnectorNeeds(
    {
      bot: triage,
      slack: { status: 'loading' },
      linear: { status: 'loading' },
      githubState: null,
      googleEmails: [],
      composio: { status: null, connections: null, unread: false },
      tools: null,
      hostName: 'Desk',
      t,
      ...sources
    },
    false,
    t
  ).map(({ need }) => need)

it('names a missing credential, and keeps Won’t start for a host that gives no reason', () => {
  const tool = { name: 'trail-map', detail: 'https://trail-map.example/mcp', remote: false }
  const needs = (reason?: 'lost-login') =>
    needsOf({
      tools: { own: [tool], problems: { 'trail-map': { kind: 'failed', detail: 'x', reason } } }
    })
  expect(needs('lost-login')).toEqual(['Saved sign-in or key is missing'])
  expect(needs()).toEqual(['Won’t start'])
})

it('says an IP allow list blocks GitHub, not that Orca is not installed', () => {
  const needs = (ipAllowListBlocked: boolean) =>
    needsOf({
      bot: { ...triage, github: {} },
      githubState: {
        account: { userId: '1', login: 'maya' },
        installUrl: 'https://github.example/install',
        installations: [],
        ipAllowListBlocked,
        defaultBotId: null
      }
    })
  expect(needs(true)).toEqual(['Blocked by IP allow list'])
  expect(needs(false)).toEqual(['Orca not installed'])
})
