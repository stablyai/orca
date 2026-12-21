import { useEffect, useState } from 'react'
import { PluginDeclarativeView } from '@/components/plugins/declarative/PluginDeclarativeView'
import { defineFixture } from '@/component-fixtures/component-fixture'
import type { PluginDeclarativeNode } from '../../../../../../shared/plugins/declarative/plugin-declarative-catalog'
import { parsePluginDeclarativeRender } from '../../../../../../shared/plugins/declarative/plugin-declarative-messages'
import { installOrcaDeclarativeRuntime } from '../../../../../../shared/plugins/declarative/runtime/orca-module'
import type { OrcaPanelModule } from '../../../../../../shared/plugins/declarative/runtime/declarative-runtime-types'

// A glob keeps the plugin's own `orca` typings out of the renderer typecheck.
const panels = import.meta.glob<OrcaPanelModule>(
  '../../../../../../../resources/plugins/launch/quibo.quibo-factory/src/workers-panel.tsx'
)

const NOTES = { ok: '', warn: ' · over 250k', alert: ' · over 300k, compact now' }
const TONES = { ok: 'neutral', warn: 'warning', alert: 'danger' }

/** Same wording as the plugin worker's context meter. */
const meter = (paneId: string, name: string, tokens: number, blocked: string | null = null) => {
  const level = tokens > 300_000 ? 'alert' : tokens > 250_000 ? 'warn' : 'ok'
  const share = (tokens / 10_000).toFixed(1)
  return {
    text: `Context ${tokens.toLocaleString('en-US')} tokens (${share}% of 1,000,000)${NOTES[level]}`,
    tone: TONES[level],
    level,
    target: { paneId, name, session: `session-${paneId}` },
    blocked
  }
}

// Ten invented workers, the panel's maximum.
const SEEDS = [
  ['running', 'worker', 'DEMO-101', 'claude', 'anthropic', 'claude-opus-5', 312_480],
  ['running', 'worker', 'DEMO-102', 'claude', 'anthropic', 'claude-sonnet-5', 265_120],
  ['running', 'tester', 'DEMO-103', 'codex', 'openai', 'gpt-5-codex', 91_300],
  ['running', 'coordinator', null, 'claude', 'anthropic', null, 44_010],
  ['waiting', 'worker', 'DEMO-104', 'droid', 'factory', 'droid-core', 180_900],
  ['waiting', 'tester', 'DEMO-105', 'claude', 'anthropic', 'claude-haiku-4-5', 12_700],
  ['error', 'worker', 'DEMO-106', 'codex', 'openai', 'gpt-5-codex', 255_000],
  ['idle', 'worker', 'DEMO-107', 'claude', 'anthropic', 'claude-sonnet-5', 40_200],
  ['idle', 'retro', null, 'claude', 'anthropic', 'claude-sonnet-5', 8_450],
  ['idle', 'worker', 'DEMO-108-with-a-very-long-ticket-id', 'droid', 'factory', null, 301_002]
] as const

const workers = SEEDS.map(([status, role, ticketId, runtime, provider, model, tokens], index) => ({
  paneId: `p${index}`,
  name: `${role}-${(ticketId ?? `demo-${index}`).toLowerCase()}`,
  role,
  ticketId,
  runtime,
  provider,
  model,
  status,
  tokens
}))

const idle = workers
  .filter((worker) => worker.status === 'idle')
  .map(({ paneId, name }) => ({ target: meter(paneId, name, 0).target, idleMs: 7_200_000 }))

const DATA = {
  targets: Object.fromEntries(
    workers.map(({ paneId, name }) => [paneId, meter(paneId, name, 0).target])
  ),
  paused: ['p7'],
  audit: [
    {
      at: Date.now() - 600_000,
      action: 'pause',
      name: workers[7].name,
      paneId: 'p7',
      error: null
    }
  ],
  list: {
    groups: Object.fromEntries(
      ['running', 'waiting', 'error', 'idle'].map((status) => [
        status,
        workers.filter((worker) => worker.status === status)
      ])
    ),
    total: workers.length,
    working: workers.filter((worker) => worker.status === 'running').length,
    idle: workers.filter((worker) => worker.status === 'idle').length,
    hidden: 0,
    unassigned: [
      {
        ...workers[0],
        paneId: 'u0',
        name: 'worker-demo-201',
        ticketId: 'DEMO-201'
      }
    ]
  },
  max: 10,
  capSource: { kind: 'engine', machine: 'mini' },
  architect: {
    paneId: 'arch',
    agent: { name: 'architect', status: 'running' },
    queued: 3,
    lastWakeAt: Date.now() - 120_000,
    error: null
  },
  context: Object.fromEntries([
    ['arch', meter('arch', 'architect', 278_400)],
    ...workers.map((worker) => [
      worker.paneId,
      meter(
        worker.paneId,
        worker.name,
        worker.tokens,
        worker.status === 'running' ? 'The agent is working' : null
      )
    ])
  ]),
  idle,
  stale: ['p7', 'p8'].map((paneId, index) => {
    const { name } = workers[Number(paneId.slice(1))]
    const ticketId = `DEMO-9${index}`
    const closedAt = Date.now() - (index + 2) * 86_400_000
    return {
      target: { ...meter(paneId, name, 0).target, ticketId, closedAt },
      status: 'idle',
      cwd: `/work/demo/${name}`
    }
  }),
  error: null
}

/** The shipped Workers view, run in the same declarative runtime the plugin frame uses. */
function WorkersPanel({ data = DATA }: { data?: typeof DATA }) {
  const [tree, setTree] = useState<PluginDeclarativeNode | null>(null)
  useEffect(() => {
    const runtime = installOrcaDeclarativeRuntime({
      bridge: {
        plugin: {
          request: async (name: string) =>
            name === 'machine-labels' ? { here: 'mini', labels: {} } : data,
          on: () => ({ dispose: () => undefined })
        }
      },
      post: (event, payload) => {
        if (event !== 'ui.render') {
          return
        }
        const rendered = parsePluginDeclarativeRender(payload)
        if (rendered.ok) {
          setTree(rendered.tree)
        } else {
          console.error(rendered.error)
        }
      }
    })
    void Object.values(panels)[0]?.().then((module) => runtime.boot(module))
    return () => runtime.dispose()
  }, [data])
  return (
    <PluginDeclarativeView
      tree={tree}
      onEvent={() => undefined}
      onOpenLink={() => undefined}
      onLoadImage={async () => null}
    />
  )
}

async function waitForLastWorker(frame: HTMLElement): Promise<void> {
  while (!frame.textContent?.includes('DEMO-108')) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

/** The width the Quibo Factory Layout preset gives the right sidebar. */
export const preset = defineFixture({
  width: 360,
  render: () => <WorkersPanel />,
  interact: waitForLastWorker
})

/** Four working agents against an org cap of three. */
export const overCap = defineFixture({
  width: 360,
  render: () => <WorkersPanel data={{ ...DATA, max: 3 }} />,
  interact: waitForLastWorker
})

/** The narrowest the right sidebar can be dragged. */
export const narrow = defineFixture({
  width: 220,
  render: () => <WorkersPanel />,
  interact: waitForLastWorker
})
