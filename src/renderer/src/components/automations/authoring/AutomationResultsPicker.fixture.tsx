import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { AutomationBotTarget } from '#shared/automations/automation-definition'
import type { BotResultPlace, BotResultPlaces } from '#shared/bots/connectors/bot-result-places'
import { AutomationResultsPicker, type ResultsPickerBot } from './AutomationResultsPicker'

const harbor: ResultsPickerBot = {
  id: 'bot-harbor',
  name: 'Harbor',
  hostId: 'local',
  linear: { workspaceId: 'w1', workspaceName: 'Tidepool' },
  slack: { appId: 'A1', teamId: 'T1' },
  discordServers: [{ guildId: '7', guildName: 'Tidepool' }]
}
const slack = (id: string, name: string, more: Partial<BotResultPlace> = {}): BotResultPlace => ({
  ref: `slack:T1:${id}`,
  app: 'slack',
  name,
  workspace: 'Tidepool',
  ...more
})
const PLACES: BotResultPlace[] = [
  slack('C1', '#harbor-releases'),
  slack('C2', '#releases'),
  { ref: 'discord:7:81', app: 'discord', name: '#announcements', workspace: 'Tidepool' }
]
const OTHERS = [
  slack('C8', '#release-notes', { joins: true }),
  slack('C9', '#ops', { joins: true })
]
const SAVED = { channel: 'slack:T1:C2', ref: 'slack:T1:C2', label: '#releases' }

type Host = (asked: { query?: string; saved?: string }) => BotResultPlaces | Promise<never>
const listing =
  (places: BotResultPlace[], more: Partial<BotResultPlaces> = {}): Host =>
  ({ query }) => ({
    places: query ? OTHERS.filter(({ name }) => name.includes(query.toLowerCase())) : places,
    ...more
  })

function Form({ resultsTo = 'chat' }: { resultsTo?: AutomationBotTarget['resultsTo'] }) {
  const [target, setTarget] = useState<AutomationBotTarget>({
    botId: harbor.id,
    runsIn: 'new',
    resultsTo
  })
  return (
    <div className="min-h-[480px] w-[280px]" data-results-to={JSON.stringify(target.resultsTo)}>
      <AutomationResultsPicker
        target={target}
        bot={harbor}
        hasEventThread={false}
        threadReplies
        onChange={setTarget}
      />
    </div>
  )
}

function picker(host: Host, resultsTo?: AutomationBotTarget['resultsTo'], opens = true) {
  return defineFixture({
    width: 320,
    setup: () => {
      window.api.runtime.call = async ({ params }) => {
        await new Promise((resolve) => setTimeout(resolve, 60))
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the picker makes one call.
        const result = await host(params as Parameters<Host>[0])
        return { ok: true, id: 'fixture', result, _meta: { runtimeId: 'fixture' } }
      }
    },
    render: () => <Form resultsTo={resultsTo} />,
    interact: async () => {
      if (opens) {
        document.querySelector<HTMLElement>('[role="combobox"]')?.click()
      }
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
  })
}

export const open = picker(listing(PLACES), SAVED)
export const gone = picker(listing(PLACES, { saved: { gone: true } }), { ...SAVED }, false)
export const oneAppFailed = picker(listing(PLACES.slice(2), { failed: ['slack'] }), SAVED)
export const olderCloud = picker(() => ({ places: null }), SAVED)
export const offline = picker(() => Promise.reject(new Error('offline')), SAVED)
export const notInAnyChannel = picker(listing([]))
export const long = picker(
  listing(
    Array.from({ length: 2000 }, (_, i) => slack(`L${i}`, `#team-${String(i).padStart(4, '0')}`)),
    { more: ['slack'] }
  )
)
