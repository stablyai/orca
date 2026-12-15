import { expect, it } from 'vitest'
import { getCompiledSchema } from '../../../../schema-validation/zod-schema-compilation'
import { MobileRelayHostWorktreesParamsSchema } from '../../../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'

it('strips unknown worktree read options while validating known fields', () => {
  const schema = getCompiledSchema(MobileRelayHostWorktreesParamsSchema)
  const snapshot = { afterSnapshotId: 'snapshot-1', acceptRowDelta: true, futureOption: true }
  const request = { hostId: 'runtime:env-1', ...snapshot }

  expect(schema.safeParse(request).data).toEqual({
    hostId: 'runtime:env-1',
    afterSnapshotId: 'snapshot-1',
    acceptRowDelta: true
  })
  expect(schema.safeParse({ ...request, acceptRowDelta: false }).success).toBe(false)
  expect(schema.safeParse(snapshot).success).toBe(false)
})
