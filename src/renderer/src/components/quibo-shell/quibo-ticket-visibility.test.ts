// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import type { QuiboEngineTicket } from '../../../../shared/quibo/control-room-types'
import { normalizeStatusCategory } from '../task-page/split-list/task-split-list-model'
import { engineStatusCategory } from './quibo-task-items'
import {
  holderOf,
  isHidden,
  readHiddenTickets,
  saveHiddenTickets,
  stateOfCategory,
  withFinished
} from './quibo-ticket-visibility'

const ticket = (extra: Partial<QuiboEngineTicket>): QuiboEngineTicket => ({
  id: 't',
  number: 1,
  cardId: 'T-1',
  title: 'Ticket',
  body: '',
  status: 'open',
  reason: null,
  workflowName: null,
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...extra
})
const mirrored = (heldBy: string, phase: 'review' | 'done' | 'deploy' | 'unknown') =>
  ticket({
    status: phase === 'done' ? 'done' : 'open',
    heldBy,
    external: { phase, status: null, url: null, createdAt: null, pullRequests: [] }
  })
const kindOf = (of: QuiboEngineTicket) => ({
  state: stateOfCategory(engineStatusCategory(of)),
  holder: holderOf(of)
})

describe('tickets hidden from Tasks and Pipeline', () => {
  beforeEach(() => window.localStorage.clear())

  it('hides only what is over until someone chooses otherwise', () => {
    const hidden = readHiddenTickets('org-a')
    const isShown = (of: QuiboEngineTicket): boolean => !isHidden(kindOf(of), hidden)
    expect([
      isShown(ticket({ status: 'done' })),
      isShown(ticket({ status: 'cancelled' })),
      isShown(mirrored('finished', 'done'))
    ]).toEqual([false, false, false])
    const live = ['open', 'waiting', 'running', 'needs-approval', 'needs-owner', 'made-up-later']
    expect(live.filter((status) => !isShown(ticket({ status })))).toEqual([])
    expect(isShown(mirrored('herdr', 'unknown'))).toBe(true)
    expect(isShown(mirrored('outside', 'deploy'))).toBe(true)

    const cardShown = (status: string): boolean =>
      !isHidden(
        { state: stateOfCategory(normalizeStatusCategory(null, status)), holder: null },
        hidden
      )
    expect(['Deployed', 'Done'].map(cardShown)).toEqual([false, false])
    expect(['To be deployed', 'Test in production', 'Blocked'].map(cardShown)).toEqual([
      true,
      true,
      true
    ])
  })

  it('keeps each organisation its own choice, and survives an unreadable one', () => {
    saveHiddenTickets('org-a', { states: [], holders: ['herdr'] })
    expect(readHiddenTickets('org-a')).toEqual({ states: [], holders: ['herdr'] })
    expect(readHiddenTickets('org-b')).toEqual({ states: ['finished'], holders: [] })
    for (const broken of ['', '{', 'null', '[]', '{"states":"finished","holders":[]}']) {
      window.localStorage.setItem('quibo.hiddenTickets.org-b', broken)
      expect(readHiddenTickets('org-b')).toEqual({ states: ['finished'], holders: [] })
    }
  })

  it('shows a finished ticket again however it was hidden, and leaves the other choices', () => {
    const hidden = { states: ['open', 'finished'], holders: ['finished', 'outside'] } as const
    const shown = withFinished(hidden, true)
    expect(isHidden(kindOf(mirrored('finished', 'done')), shown)).toBe(false)
    expect(isHidden(kindOf(ticket({})), shown)).toBe(true)
    expect(isHidden(kindOf(mirrored('outside', 'review')), shown)).toBe(true)
    // A tool this app does not know yet must not make its tickets disappear.
    expect(isHidden(kindOf(mirrored('new-tool', 'review')), shown)).toBe(false)
  })
})
