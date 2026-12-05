import { useMemo } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import '../../appearance/native-chat-appearance.css'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { NativeChatFollowUpSendContext } from '../../messages/follow-up/native-chat-follow-up-send'
import { NativeChatCardBlock } from './NativeChatCardBlock'
import { NativeChatCardsContext, useOrcaUiChatCards } from './native-chat-cards-context'

const CHOICE = `[{"version":"1.0","createSurface":{"surfaceId":"db","components":[
    {"id":"root","component":"Card","child":"body"},
    {"id":"body","component":"Column","children":["title","why","pick","row"]},
    {"id":"title","component":"Text","text":"**Which database should we use?**"},
    {"id":"why","component":"Text","variant":"caption","text":"Both work with the current ORM."},
    {"id":"pick","component":"ChoicePicker","label":"Hosting","displayStyle":"chips","options":[{"label":"Managed","value":"managed"},{"label":"Self-hosted","value":"self"}],"value":{"@path":"/hosting"}},
    {"id":"row","component":"Row","children":["pg","sqlite"]},
    {"id":"pg","component":"Button","variant":"primary","child":"pg-label","action":{"event":{"name":"choose_db","context":{"db":"postgres"}}}},
    {"id":"pg-label","component":"Text","text":"Postgres"},
    {"id":"sqlite","component":"Button","child":"sqlite-label","action":{"event":{"name":"choose_db","context":{"db":"sqlite"}}}},
    {"id":"sqlite-label","component":"Text","text":"SQLite"}
  ],"dataModel":{"hosting":["managed"]}}}]`

const FORM = `{"version":"1.0","createSurface":{"surfaceId":"form","components":[
    {"id":"root","component":"Card","child":"col"},
    {"id":"col","component":"Column","children":["name","seats","agree","go"]},
    {"id":"name","component":"TextField","label":"Project name","value":{"@path":"/name"}},
    {"id":"seats","component":"Slider","label":"Seats","min":1,"max":50,"value":{"@path":"/seats"}},
    {"id":"agree","component":"CheckBox","label":"Send me the invoice","value":{"@path":"/invoice"}},
    {"id":"go","component":"Button","variant":"primary","child":"go-label","action":{"event":{"name":"create","context":{"seats":{"@path":"/seats"}}}}},
    {"id":"go-label","component":"Text","text":{"@call":"formatString","args":{"value":"Create for \${/seats} seats"}}}
  ],"dataModel":{"name":"orca-web","seats":12,"invoice":true}}}`

const DATA = `{"version":"1.0","createSurface":{"surfaceId":"stats","components":[
    {"id":"root","component":"Card","child":"col"},
    {"id":"col","component":"Column","children":["metrics","chart","table"]},
    {"id":"metrics","component":"Row","children":["m1","m2","m3"],"justify":"spaceBetween"},
    {"id":"m1","component":"Metric","label":"p95 latency","value":"182 ms","delta":"-12%","trend":"down"},
    {"id":"m2","component":"Metric","label":"Error rate","value":"0.4%","delta":"+0.1","trend":"up"},
    {"id":"m3","component":"Metric","label":"Requests","value":{"@call":"formatNumber","args":{"value":1284000}}},
    {"id":"chart","component":"Chart","chartType":"bar","title":"Latency by region (ms)","labels":["us-east","us-west","eu","ap"],"series":[{"label":"p50","values":[80,95,110,140]},{"label":"p95","values":[170,182,210,260]}]},
    {"id":"table","component":"Table","columns":[{"key":"region","label":"Region"},{"key":"p95","label":"p95","align":"end"}],"rows":[{"region":"us-east","p95":"170 ms"},{"region":"eu","p95":"210 ms"}]}
  ]}}`

const TABLE = `{"version":"1.0","createSurface":{"surfaceId":"release","components":[
    {"id":"root","component":"Card","child":"col"},
    {"id":"col","component":"Column","children":["title","metrics","facts","table"]},
    {"id":"title","component":"Text","text":"**Release 1.9 readiness**"},
    {"id":"metrics","component":"Row","children":["m1","m2","m3"],"justify":"spaceBetween"},
    {"id":"m1","component":"Metric","label":"Tests passing","value":"1,284","delta":"+36","trend":"up"},
    {"id":"m2","component":"Metric","label":"Open blockers","value":"2","delta":"-3","trend":"down"},
    {"id":"m3","component":"Metric","label":"Bundle size","value":"412 KB","delta":"0","trend":"flat"},
    {"id":"facts","component":"KeyValue","items":[{"label":"Branch","value":"release/1.9"},{"label":"Cut","value":"Dec 4, 10:00"},{"label":"Owner","value":"Platform team"}]},
    {"id":"table","component":"Table","caption":"Blockers","columns":[{"key":"id","label":"Issue"},{"key":"area","label":"Area"},{"key":"eta","label":"ETA","align":"end"}],"rows":[{"id":"#4812","area":"Sync","eta":"Today"},{"id":"#4820","area":"Installer","eta":"Tomorrow"}]}
  ]}}`

const CHARTS = `{"version":"1.0","createSurface":{"surfaceId":"charts","components":[
    {"id":"root","component":"Card","child":"col"},
    {"id":"col","component":"Column","children":["bar","line"]},
    {"id":"bar","component":"Chart","chartType":"bar","title":"Build time by job (s)","labels":["lint","types","unit","e2e"],"series":[{"label":"main","values":[42,88,130,410]},{"label":"this branch","values":[40,85,122,365]}]},
    {"id":"line","component":"Chart","chartType":"line","title":"Weekly active chats","labels":["W1","W2","W3","W4","W5","W6"],"series":[{"label":"desktop","values":[820,860,910,980,1040,1120]},{"label":"phone","values":[210,260,330,390,470,540]}]}
  ]}}`

const DEPLOY = `{"version":"1.0","createSurface":{"surfaceId":"deploy","components":[
    {"id":"root","component":"Card","child":"col"},
    {"id":"col","component":"Column","children":["title","status","facts"]},
    {"id":"title","component":"Text","text":"**Staging deploy**"},
    {"id":"status","component":"Metric","label":"Status","value":{"@path":"/status"},"caption":{"@path":"/note"}},
    {"id":"facts","component":"KeyValue","items":{"@path":"/facts"}}
  ],"dataModel":{"status":"Building","note":"Started 10:02","facts":[{"label":"Commit","value":"9f3c2e1"},{"label":"Step","value":"2 of 4"}]}}}`

const DEPLOY_DONE = `{"version":"1.0","updateDataModel":{"surfaceId":"deploy","path":"/","value":{"status":"Live","note":"Finished 10:09, 7 min","facts":[{"label":"Commit","value":"9f3c2e1"},{"label":"Step","value":"4 of 4"},{"label":"URL","value":"staging.example.dev"}]}}}`

const BROKEN = `{"version":"1.0","createSurface":{"surfaceId":"broken","components":[
    {"id":"root","component":"Card","child":"missing"},
    {"id":"x","component":"Text","text":"hi","variant":"h1"}
  ]}}`

function Cards({ sources }: { sources: string[] }): React.JSX.Element {
  return (
    <div className="native-chat-appearance space-y-2 p-4 text-chat-foreground">
      {sources.map((source) => (
        <NativeChatCardBlock key={source} source={source} final />
      ))}
    </div>
  )
}

function reply(id: string, text: string): NativeChatMessage {
  return {
    id,
    role: 'assistant',
    blocks: [{ type: 'text', text }],
    timestamp: null,
    source: 'transcript'
  }
}

/** Cards inside a chat: blocks share surfaces (later replies update earlier cards) and clicks send. */
function ChatCards({ turns }: { turns: { prose: string; card: string }[] }): React.JSX.Element {
  const messages = useMemo(
    () =>
      turns.map((turn, index) =>
        reply(`r${index}`, `${turn.prose}\n\n\`\`\`orca-ui\n${turn.card}\n\`\`\``)
      ),
    [turns]
  )
  const cards = useOrcaUiChatCards(messages, 'fixture', null)
  const send = useMemo(() => ({ sessionId: 'fixture', send: async () => true }), [])
  return (
    <NativeChatFollowUpSendContext value={send}>
      <NativeChatCardsContext value={cards}>
        <div className="native-chat-appearance space-y-2 p-4 text-sm text-chat-foreground">
          {turns.map((turn) => (
            <div key={turn.card}>
              <p>{turn.prose}</p>
              <NativeChatCardBlock source={turn.card} final />
            </div>
          ))}
        </div>
      </NativeChatCardsContext>
    </NativeChatFollowUpSendContext>
  )
}

const CHOICE_TURN = [{ prose: 'Both fit. Pick one and I will wire it up.', card: CHOICE }]

function clickButton(label: string) {
  return (frame: HTMLElement): void => {
    const button = [...frame.querySelectorAll('button')].find((b) => b.textContent === label)
    button?.click()
  }
}

export const chatChoice = defineFixture({
  width: 560,
  render: () => <ChatCards turns={CHOICE_TURN} />
})
export const chatChosen = defineFixture({
  width: 560,
  render: () => <ChatCards turns={CHOICE_TURN} />,
  interact: async (frame) => {
    clickButton('SQLite')(frame)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
})
export const chatForm = defineFixture({
  width: 560,
  render: () => (
    <ChatCards turns={[{ prose: 'Fill this in and I will create the project.', card: FORM }]} />
  )
})
export const tableMetrics = defineFixture({ width: 600, render: () => <Cards sources={[TABLE]} /> })
export const charts = defineFixture({ width: 600, render: () => <Cards sources={[CHARTS]} /> })
export const updatedInPlace = defineFixture({
  width: 560,
  render: () => (
    <ChatCards
      turns={[
        { prose: 'Deploying to staging now.', card: DEPLOY },
        { prose: 'Done: staging is live.', card: DEPLOY_DONE }
      ]}
    />
  )
})
export const narrow = defineFixture({
  width: 320,
  render: () => <ChatCards turns={[...CHOICE_TURN, { prose: 'Where it stands:', card: TABLE }]} />
})
export const choice = defineFixture({ width: 560, render: () => <Cards sources={[CHOICE]} /> })
export const form = defineFixture({ width: 560, render: () => <Cards sources={[FORM]} /> })
export const data = defineFixture({ width: 560, render: () => <Cards sources={[DATA]} /> })
export const broken = defineFixture({ width: 560, render: () => <Cards sources={[BROKEN]} /> })
export const streaming = defineFixture({
  width: 560,
  render: () => (
    <div className="native-chat-appearance p-4">
      <NativeChatCardBlock source={CHOICE.slice(0, CHOICE.indexOf('"id":"pick"'))} final={false} />
    </div>
  )
})
