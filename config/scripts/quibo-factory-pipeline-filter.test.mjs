import { expect, it } from 'vitest'
import {
  filterPipeline,
  NO_PIPELINE_FILTER
} from '../../resources/plugins/launch/quibo.quibo-factory/src/pipeline-filter.ts'

const card = (id, extra = {}) => ({
  id,
  title: `Title of ${id}`,
  phase: 'x',
  workflow: 'build',
  autoClose: null,
  worker: 'worker-1',
  pr: null,
  morePrs: 0,
  usage: '',
  needsHuman: false,
  canary: false,
  reason: '',
  ...extra
})

const entries = [
  { card: card('Q-1', { review: 'pending', pr: { label: '#101', href: null } }), phase: 2 },
  { card: card('Q-2', { needsHuman: true }), phase: 0 },
  { card: card('Q-3', { merged: true, pr: { label: '#103', href: null } }), phase: 3 },
  { card: card('Q-4'), phase: 1 }
]

const ids = (rows) => rows.map(({ card: { id } }) => id)

it('splits tickets into running, waiting and done', () => {
  expect(
    ['running', 'waiting', 'done'].map((status) =>
      ids(filterPipeline(entries, { ...NO_PIPELINE_FILTER, status }))
    )
  ).toEqual([['Q-4'], ['Q-1', 'Q-2'], ['Q-3']])
})

it('searches ID, title, PR label and phase name, case-insensitively', () => {
  const search = (text) => ids(filterPipeline(entries, { ...NO_PIPELINE_FILTER, search: text }))
  expect(search('  q-2 ')).toEqual(['Q-2'])
  expect(search('TITLE OF Q-3')).toEqual(['Q-3'])
  expect(search('#101')).toEqual(['Q-1'])
  expect(search('merged')).toEqual([])
  expect(search('review')).toEqual(['Q-3'])
})

it('combines status and search, and returns nothing when no ticket matches', () => {
  expect(ids(filterPipeline(entries, { status: 'waiting', search: '#103' }))).toEqual([])
  expect(filterPipeline(entries, { status: 'running', search: 'Q-1' })).toEqual([])
  expect(ids(filterPipeline(entries, { status: 'all', search: 'Q-' }))).toEqual([
    'Q-1',
    'Q-2',
    'Q-3',
    'Q-4'
  ])
})
