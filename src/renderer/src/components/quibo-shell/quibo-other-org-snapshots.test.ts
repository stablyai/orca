import { describe, expect, it } from 'vitest'
import type { QuiboOrgSnapshot, QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import { planOtherOrgReads } from './quibo-other-org-snapshots'

const org = (name: string, needsYouCount: number, marker?: string): QuiboOrgSummary => ({
  id: name,
  name,
  initials: name.slice(0, 2),
  engineUrl: '',
  online: true,
  needsYouCount,
  needsYouMarker: marker,
  openTasksCount: 0,
  runningAgentsCount: 0,
  error: null
})

const snapshot = (summary: QuiboOrgSummary): QuiboOrgSnapshot => ({
  org: summary,
  online: true,
  error: null,
  actorKind: 'person',
  notionConnected: false,
  notionDataSourceName: null,
  tickets: [],
  approvals: [],
  claims: [],
  machines: [],
  projects: [],
  syncedAt: ''
})

const reread = (orgs: QuiboOrgSummary[], last: QuiboOrgSnapshot[]): string[] =>
  planOtherOrgReads(orgs, 'Selected', last)
    .filter(({ kept }) => kept === null)
    .map(({ orgName }) => orgName)

describe('planOtherOrgReads', () => {
  it('reads only new or changed orgs and keeps the rest in org order', () => {
    const same = snapshot(org('Same', 1, 'm1'))
    const orgs = [
      org('Selected', 2, 's2'),
      org('New', 1, 'n1'),
      org('Same', 1, 'm1'),
      org('Changed', 1, 'c2')
    ]
    expect(planOtherOrgReads(orgs, 'Selected', [snapshot(org('Changed', 1, 'c1')), same])).toEqual([
      { orgName: 'New', kept: null },
      { orgName: 'Same', kept: same },
      { orgName: 'Changed', kept: null }
    ])
  })

  it('drops an org with nothing waiting', () => {
    expect(
      planOtherOrgReads([org('Done', 0, 'd1')], 'Selected', [snapshot(org('Done', 0, 'd1'))])
    ).toEqual([])
  })

  it('always reads orgs without a marker, and again after a failed read', () => {
    expect(reread([org('Old', 1)], [snapshot(org('Old', 1))])).toEqual(['Old'])
    const failed = { ...snapshot(org('Flaky', 0)), online: false }
    expect(reread([org('Flaky', 1, 'f1')], [failed])).toEqual(['Flaky'])
  })
})
