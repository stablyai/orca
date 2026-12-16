import { expect, it } from 'vitest'
import { translate } from '@/i18n/i18n'
import { workerDockSummary } from './worker-dock-summary'
import { workerDockRegionLabel } from './worker-dock-labels'
import type { WorkerDockRowView } from './WorkerDockRow'

type Row = Pick<WorkerDockRowView, 'id' | 'kind' | 'foreground'>
const worker = (id: string): Row => ({ id, kind: 'worker' })
const subagent = (id: string): Row => ({ id, kind: 'agent' })
const own = (id: string): Row => ({ id, kind: 'command', foreground: true })
const background = (id: string): Row => ({ id, kind: 'command' })

function words(list: Row[]) {
  const rows = new Map(list.map((row) => [row.id, row]))
  const summary = workerDockSummary(
    list.map((row) => ({ id: row.id, kind: row.kind, state: 'running' as const })),
    rows,
    translate
  )
  return {
    chip: summary.label,
    spoken: summary.spoken,
    region: workerDockRegionLabel(translate, summary),
    workers: summary.workers,
    subagents: summary.subagents
  }
}

it.each([
  [[own('a')], '1 command running', '1 command running', 'Commands'],
  [[own('a'), own('b')], '2 commands running', '2 commands running', 'Commands'],
  [
    [own('a'), background('b')],
    '1 command running · 1 background command',
    '1 command running, 1 background command',
    'Commands'
  ],
  [
    [worker('w1'), worker('w2'), own('a')],
    '2 workers · 1 command',
    '2 workers, 1 command running',
    'Workers and commands'
  ],
  [
    [subagent('s'), own('a'), background('b')],
    '1 subagent · 2 commands',
    '1 subagent, 1 command running, 1 background command',
    'Subagents and commands'
  ],
  [[background('b')], '1 background command', '1 background command', 'Background commands']
])('names %j as %s', (list, chip, spoken, region) => {
  const counted = words(list)
  expect([counted.chip, counted.spoken, counted.region]).toEqual([chip, spoken, region])
  // A command is never a worker or a subagent.
  expect(counted.workers).toBe(list.filter((row) => row.kind === 'worker').length)
  expect(counted.subagents).toBe(list.filter((row) => row.kind === 'agent').length)
})
