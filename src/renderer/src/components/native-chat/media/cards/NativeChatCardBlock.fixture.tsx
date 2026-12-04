import { defineFixture } from '../../../../component-fixtures/component-fixture'
import '../../appearance/native-chat-appearance.css'
import { NativeChatCardBlock } from './NativeChatCardBlock'

const CHOICE = JSON.stringify([
  {
    version: '1.0',
    createSurface: {
      surfaceId: 'db',
      components: [
        { id: 'root', component: 'Card', child: 'body' },
        { id: 'body', component: 'Column', children: ['title', 'why', 'pick', 'row'] },
        { id: 'title', component: 'Text', text: '**Which database should we use?**' },
        {
          id: 'why',
          component: 'Text',
          variant: 'caption',
          text: 'Both work with the current ORM.'
        },
        {
          id: 'pick',
          component: 'ChoicePicker',
          label: 'Hosting',
          displayStyle: 'chips',
          options: [
            { label: 'Managed', value: 'managed' },
            { label: 'Self-hosted', value: 'self' }
          ],
          value: { '@path': '/hosting' }
        },
        { id: 'row', component: 'Row', children: ['pg', 'sqlite'] },
        {
          id: 'pg',
          component: 'Button',
          variant: 'primary',
          child: 'pg-label',
          action: { event: { name: 'choose_db', context: { db: 'postgres' } } }
        },
        { id: 'pg-label', component: 'Text', text: 'Postgres' },
        {
          id: 'sqlite',
          component: 'Button',
          child: 'sqlite-label',
          action: { event: { name: 'choose_db', context: { db: 'sqlite' } } }
        },
        { id: 'sqlite-label', component: 'Text', text: 'SQLite' }
      ],
      dataModel: { hosting: ['managed'] }
    }
  }
])

const FORM = JSON.stringify({
  version: '1.0',
  createSurface: {
    surfaceId: 'form',
    components: [
      { id: 'root', component: 'Card', child: 'col' },
      { id: 'col', component: 'Column', children: ['name', 'seats', 'agree', 'go'] },
      { id: 'name', component: 'TextField', label: 'Project name', value: { '@path': '/name' } },
      {
        id: 'seats',
        component: 'Slider',
        label: 'Seats',
        min: 1,
        max: 50,
        value: { '@path': '/seats' }
      },
      {
        id: 'agree',
        component: 'CheckBox',
        label: 'Send me the invoice',
        value: { '@path': '/invoice' }
      },
      {
        id: 'go',
        component: 'Button',
        variant: 'primary',
        child: 'go-label',
        action: { event: { name: 'create', context: { seats: { '@path': '/seats' } } } }
      },
      {
        id: 'go-label',
        component: 'Text',
        text: { '@call': 'formatString', args: { value: 'Create for ${/seats} seats' } }
      }
    ],
    dataModel: { name: 'orca-web', seats: 12, invoice: true }
  }
})

const DATA = JSON.stringify({
  version: '1.0',
  createSurface: {
    surfaceId: 'stats',
    components: [
      { id: 'root', component: 'Card', child: 'col' },
      { id: 'col', component: 'Column', children: ['metrics', 'chart', 'table'] },
      { id: 'metrics', component: 'Row', children: ['m1', 'm2', 'm3'], justify: 'spaceBetween' },
      {
        id: 'm1',
        component: 'Metric',
        label: 'p95 latency',
        value: '182 ms',
        delta: '-12%',
        trend: 'down'
      },
      {
        id: 'm2',
        component: 'Metric',
        label: 'Error rate',
        value: '0.4%',
        delta: '+0.1',
        trend: 'up'
      },
      {
        id: 'm3',
        component: 'Metric',
        label: 'Requests',
        value: { '@call': 'formatNumber', args: { value: 1284000 } }
      },
      {
        id: 'chart',
        component: 'Chart',
        chartType: 'bar',
        title: 'Latency by region (ms)',
        labels: ['us-east', 'us-west', 'eu', 'ap'],
        series: [
          { label: 'p50', values: [80, 95, 110, 140] },
          { label: 'p95', values: [170, 182, 210, 260] }
        ]
      },
      {
        id: 'table',
        component: 'Table',
        columns: [
          { key: 'region', label: 'Region' },
          { key: 'p95', label: 'p95', align: 'end' }
        ],
        rows: [
          { region: 'us-east', p95: '170 ms' },
          { region: 'eu', p95: '210 ms' }
        ]
      }
    ]
  }
})

const BROKEN = JSON.stringify({
  version: '1.0',
  createSurface: {
    surfaceId: 'broken',
    components: [
      { id: 'root', component: 'Card', child: 'missing' },
      { id: 'x', component: 'Text', text: 'hi', variant: 'h1' }
    ]
  }
})

function Cards({ sources }: { sources: string[] }): React.JSX.Element {
  return (
    <div className="native-chat-appearance space-y-2 p-4 text-chat-foreground">
      {sources.map((source, index) => (
        <NativeChatCardBlock key={index} source={source} final />
      ))}
    </div>
  )
}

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
