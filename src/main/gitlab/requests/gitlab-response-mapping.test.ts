import { describe, expect, it } from 'vitest'
import { mapMRInfo, mapMRToWorkItem } from './gitlab-response-mapping'

const openMR = { iid: 7, state: 'opened', title: 'refactor parser' }

describe('GitLab MR draft state', () => {
  it("trusts GitLab's draft flags over a WIP: title prefix", () => {
    const raw = { ...openMR, title: 'WIP: x', draft: false, work_in_progress: false }
    expect(mapMRToWorkItem(raw, 'group/app').state).toBe('opened')
    expect(mapMRInfo(raw, 'neutral').state).toBe('opened')
  })

  it('reads work_in_progress when glab JSON zero-fills draft for an older server', () => {
    const raw = { ...openMR, draft: false, work_in_progress: true }
    expect(mapMRToWorkItem(raw, 'group/app').state).toBe('draft')
    expect(mapMRInfo(raw, 'neutral').state).toBe('draft')
  })
})
