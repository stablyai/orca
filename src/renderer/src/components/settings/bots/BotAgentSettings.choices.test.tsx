// A bot's Settings > Agent and model offers only the agents enabled and installed on its host, never
// the chats that would install an agent first, and always the bot's own agent, saying why it can't run.
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { NewTabAgentMenuRow } from '../../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentPickerEntry } from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { BotAgent } from '../../../../../shared/bot-types'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'

const host = vi.hoisted(() => {
  const rows: NewTabAgentMenuRow[] = []
  const detectedIds: TuiAgent[] = []
  const disabledTuiAgents: string[] = []
  return { rows, detectedIds, disabledTuiAgents }
})

// The host's agent menu as the observation publishes it.
vi.mock('@/components/agent/launch-menu/use-new-tab-agent-menu-rows', () => ({
  useAgentMenuObservation: () => ({
    model: {
      state: 'settled',
      rows: host.rows,
      detection: { detectedIds: host.detectedIds, isLoading: false }
    },
    preferences: { disabledTuiAgents: host.disabledTuiAgents }
  })
}))
// The picker's entries come from the menu rows, as the inventory builds them before reading catalogs.
vi.mock('@/components/agent/use-agent-launch-picker-inventory', async (importOriginal) => {
  const picker = await import('../../../../../shared/agent-launch/picker/agent-launch-picker')
  const seeds =
    await import('../../../../../shared/agent-launch/picker/agent-launch-picker-defaults')
  return {
    ...(await importOriginal<object>()),
    useAgentLaunchPickerInventory: (
      _worktreeId: string | undefined,
      model: { state: string; rows?: NewTabAgentMenuRow[] }
    ) =>
      model.state === 'settled'
        ? picker.agentPickerEntriesFromRows(
            model.rows ?? [],
            host.detectedIds,
            (agent) => seeds.agentPickerChoiceSeeds(agent, null),
            (agent) => agent,
            null
          )
        : []
  }
})
// The dropdown itself: the agent rail it would show and the real search rows for those agents, or its
// empty state.
vi.mock('@/components/agent/AgentLaunchPicker', async (importOriginal) => {
  const { Command, CommandList } = await import('@/components/ui/command')
  const { AgentPickerSearchResults } = await import('@/components/agent/agent-picker-search-rows')
  return {
    ...(await importOriginal<object>()),
    AgentLaunchPicker: ({ entries }: { entries: readonly AgentPickerEntry[] }) =>
      entries.length ? (
        <>
          <ul>
            {entries.map((entry) => (
              <li key={entry.agent} data-agent={entry.agent} />
            ))}
          </ul>
          <section data-search="">
            <Command>
              <CommandList>
                <AgentPickerSearchResults
                  agents={entries}
                  results={[]}
                  choices={[]}
                  query=""
                  onPick={() => {}}
                  onPickAgent={() => {}}
                />
              </CommandList>
            </Command>
          </section>
        </>
      ) : (
        <p>No agents detected</p>
      )
  }
})
vi.mock('@/components/wsl-host-mark/WslHostMark', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useWslHostDistro: () => null
}))
vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  botHostTarget: () => ({ kind: 'local' })
}))
vi.mock('@/components/bots/bot-home-chat-confirm', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useConfirmBotAgentSwitch: () => async () => true
}))
vi.mock('@/i18n/use-translate', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslate: () => (_key: string, fallback: string) => fallback
}))
vi.mock('./use-bot-settings-model', () => ({ useBotSettingsModel: () => undefined }))

import { BotAgentSettings } from './BotGeneralSettings'

function render(agent: BotAgent): {
  agents: string[]
  html: string
  searchStatus: (agent: string) => string | undefined
} {
  const html = renderToStaticMarkup(
    <BotAgentSettings bot={makeTestBot({ agent })} update={async () => null} />
  )
  const search = html.slice(html.indexOf('<section data-search=""'))
  return {
    agents: [...html.matchAll(/data-agent="([^"]+)"/g)].map((match) => match[1]),
    html,
    // What search says beside the agent's name (the inventory here labels agents by id).
    searchStatus: (name) =>
      new RegExp(
        `>${name}</span>(?:<span class="text-xs text-muted-foreground">([^<]*)</span>)?`
      ).exec(search)?.[1]
  }
}

function hostHas(rows: NewTabAgentMenuRow[], detectedIds: TuiAgent[], disabled: string[]): void {
  host.rows.splice(0, host.rows.length, ...rows)
  host.detectedIds.splice(0, host.detectedIds.length, ...detectedIds)
  host.disabledTuiAgents.splice(0, host.disabledTuiAgents.length, ...disabled)
}

describe('BotAgentSettings agent picker', () => {
  it('offers only the agents enabled and installed here, then the bot’s own agent', () => {
    // Codex and Grok run here; Claude, the bot's agent, is turned off in Agent settings, so the menu
    // has no row for it; Kimi and Cursor are only chats that would install them first. Claude can't
    // run here, so it follows the agents that can.
    hostHas(
      [
        { kind: 'cli', agent: 'codex', chat: true },
        { kind: 'chat', agent: 'grok' },
        { kind: 'chat', agent: 'kimi', setup: true },
        { kind: 'chat', agent: 'cursor', setup: true }
      ],
      ['codex', 'grok'],
      ['claude']
    )
    expect(render('claude').agents).toEqual(['codex', 'grok', 'claude'])
  })

  it('keeps the bot’s own agent in the picker, and says why, when nothing else runs here', () => {
    // Codex, the bot's agent, is turned off; every other agent would install first.
    hostHas(
      [
        { kind: 'chat', agent: 'kimi', setup: true },
        { kind: 'chat', agent: 'cursor', setup: true }
      ],
      [],
      ['codex']
    )
    const { agents, html } = render('codex')
    expect(agents).toEqual(['codex'])
    expect(html).not.toContain('No agents detected')
    expect(html).toContain('Off in Agent settings')
  })

  it('says in search that the bot’s own agent is off, not that it needs installing', () => {
    // Codex, the bot's agent, is installed but turned off; Kimi would really install first.
    hostHas(
      [
        { kind: 'chat', agent: 'claude' },
        { kind: 'chat', agent: 'kimi', setup: true }
      ],
      ['claude'],
      ['codex']
    )
    const { searchStatus } = render('codex')
    expect(searchStatus('codex')).toBe('Off in Agent settings')
  })

  it('says in search why the bot’s own agent has no chat here, and lists it after the ones that run', () => {
    // Claude, the bot's agent, runs in a terminal here but has no chat on this host; Codex runs.
    hostHas(
      [
        { kind: 'cli', agent: 'codex', chat: true },
        { kind: 'chat-unavailable', agent: 'claude', reason: 'not-on-host' },
        { kind: 'cli', agent: 'claude' }
      ],
      ['codex', 'claude'],
      []
    )
    const { agents, searchStatus } = render('claude')
    expect(agents).toEqual(['codex', 'claude'])
    expect(searchStatus('claude')).toBe('No chat on this host')
  })

  it('still says a bot’s own agent that would install first needs installing', () => {
    hostHas(
      [
        { kind: 'chat', agent: 'claude' },
        { kind: 'chat', agent: 'kimi', setup: true }
      ],
      ['claude'],
      []
    )
    expect(render('kimi').searchStatus('kimi')).toBe('Install required')
  })
})
