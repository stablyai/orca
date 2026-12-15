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
  statusHead: 'h1'
}

describe('resolveDivergedTwinsNextStep', () => {
  it('keeps Pull primary after Orca rebased when Push goes to another remote', () => {
    expect(resolveDivergedTwinsNextStep(base)).toBe('force_push')
    expect(
      resolveDivergedTwinsNextStep({
        ...base,
        remoteStatus: { ...twins, pushesToUpstream: undefined }
      })
    ).toBe('pull')
    expect(
      resolveDivergedTwinsNextStep({
        ...base,
        pushTarget: { remoteName: 'fork', branchName: 'topic' }
      })
    ).toBe('pull')
  })

  it('returns ff_only when pullFastForwardOnly is true unless Orca rebase resolves on upstream', () => {
    const ffOnlyTwins = { ...twins, pullFastForwardOnly: true }
    expect(
      resolveDivergedTwinsNextStep({
        ...base,
        remoteStatus: ffOnlyTwins,
        orcaRebase: null
      })
    ).toBe('ff_only')
    // Proven Orca rebase landing on upstream still promotes Force Push even with pull.ff=only.
    expect(
      resolveDivergedTwinsNextStep({
        ...base,
        remoteStatus: ffOnlyTwins
      })
    ).toBe('force_push')
    // When Orca rebase marker no longer matches HEAD or push goes elsewhere, fall back to ff_only.
    expect(
      resolveDivergedTwinsNextStep({
        ...base,
        remoteStatus: ffOnlyTwins,
        statusHead: 'moved'
      })
    ).toBe('ff_only')
    expect(
      resolveDivergedTwinsNextStep({
        ...base,
        remoteStatus: { ...ffOnlyTwins, pushesToUpstream: undefined }
      })
    ).toBe('ff_only')
  })
})
