import { describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { buildHotelResidents, type HotelSourceSession } from './hotel-residents'
import { hotelBotFilterKey, hotelFilterOptions } from './hotel-filter-options'

const STUDIO = toRuntimeExecutionHostId('studio')
const HOSTS = new Map([
  ['local', { id: 'local', label: 'This computer', available: true }],
  [STUDIO, { id: STUDIO, label: 'Studio', available: true }]
])

function chat(
  sessionId: string,
  hostId: string,
  bot: HotelSourceSession['bot']
): HotelSourceSession {
  return {
    paneKey: `structured-agent-session-${sessionId}:leaf`,
    hostId,
    hostAvailable: true,
    projectId: 'hotel:bot-homes',
    projectName: 'Bots',
    worktreeId: 'folder:home',
    worktreeName: 'Atlas',
    workspaceKind: 'folder',
    tabId: `tab-${sessionId}`,
    leafId: 'leaf',
    agentType: 'claude',
    rowState: 'working',
    task: '',
    entry: {
      state: 'working',
      prompt: 'plan',
      updatedAt: 1,
      stateStartedAt: 1,
      paneKey: `structured-agent-session-${sessionId}:leaf`,
      stateHistory: [],
      orcaSessionId: sessionId,
      structuredHostOwned: true
    },
    chatSessionId: sessionId,
    hasLivePty: false,
    subagents: [],
    ...(bot ? { bot } : {})
  }
}

describe('hotelFilterOptions', () => {
  it('keeps bots with the same id on two computers apart, named by computer', () => {
    const residents = buildHotelResidents(
      [
        chat('home-local', 'local', { id: 'atlas', name: 'Atlas' }),
        chat('side-local', 'local', { id: 'atlas', name: 'Atlas' }),
        chat('home-studio', STUDIO, { id: 'atlas', name: 'Atlas' }),
        chat('home-borealis', 'local', { id: 'borealis', name: 'Borealis' }),
        chat('plain', 'local', undefined)
      ],
      2
    )
    const { bots } = hotelFilterOptions(residents, HOSTS, new Map())
    expect(bots).toEqual([
      // Sorted by label.
      [`${STUDIO}|atlas`, 'Atlas · Studio'],
      ['local|atlas', 'Atlas · This computer'],
      ['local|borealis', 'Borealis']
    ])
    // Each choice matches only its own computer's bot: both local Atlas chats, not Studio's.
    const matching = (value: string) =>
      residents.filter((resident) => hotelBotFilterKey(resident) === value).length
    expect(matching('local|atlas')).toBe(2)
    expect(matching(`${STUDIO}|atlas`)).toBe(1)
    expect(residents.filter((resident) => hotelBotFilterKey(resident) === null)).toHaveLength(1)
  })
})
