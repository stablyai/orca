import { describe, expect, it } from 'vitest'
import { resolveDivergedTwinsNextStep } from './use-panel-model'
import { orcaRebaseMarkerFromResult } from '../sync/orca-rebase-marker'
import type { GitUpstreamStatus } from '../../../../../../shared/git/status/git-status-types'

const twins: GitUpstreamStatus = {
  hasUpstream: true,
  upstreamName: 'origin/topic',
  ahead: 1,
  behind: 1,
  hasPatchIdCollision: true,
  pushesToUpstream: true,
  headOid: 'h1',
  upstreamOid: 'u1'
}
const base = {
  conflictOperation: 'unknown' as const,
  remoteStatus: twins,
  orcaRebase: orcaRebaseMarkerFromResult('topic', { integratedUpstreamOid: 'u1', headOid: 'h1' }),
  branchName: 'topic',
  pushTarget: undefined,
  statusHead: 'h1',
  orcaRebaseApplies: true
}
const step = (args: Parameters<typeof resolveDivergedTwinsNextStep>[0]) =>
  resolveDivergedTwinsNextStep(args).nextStep

describe('resolveDivergedTwinsNextStep', () => {
  it('keeps Pull primary after Orca rebased when Push goes to another remote', () => {
    expect(step(base)).toBe('force_push')
    expect(
      step({
        ...base,
        remoteStatus: { ...twins, pushesToUpstream: undefined }
      })
    ).toBe('pull')
    expect(
      step({
        ...base,
        pushTarget: { remoteName: 'fork', branchName: 'topic' }
      })
    ).toBe('pull')
  })

  it('keeps Force Push after Orca rebased under pull.ff=only but drops the Pull step', () => {
    const ffOnly = { ...twins, pullFastForwardOnly: true }
    expect(step({ ...base, remoteStatus: ffOnly })).toBe('force_push')
    expect(
      step({
        ...base,
        remoteStatus: { ...ffOnly, pushesToUpstream: undefined }
      })
    ).toBeUndefined()
  })

  it('keeps Push and the rest of the menu for twins that need Pull under pull.ff=only', () => {
    const ffOnly = { ...twins, pullFastForwardOnly: true }
    const toFork = {
      ...base,
      remoteStatus: ffOnly,
      pushTarget: { remoteName: 'fork', branchName: 'topic' }
    }
    const extraCommit = { ...base, remoteStatus: { ...ffOnly, headOid: 'h2' }, statusHead: 'h2' }
    for (const args of [toFork, extraCommit]) {
      expect(resolveDivergedTwinsNextStep(args)).toEqual({
        nextStep: undefined,
        suppressPullAfterRebase: false
      })
    }
  })
})
