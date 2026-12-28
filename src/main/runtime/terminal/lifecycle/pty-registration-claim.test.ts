import { expect, it } from 'vitest'
import {
  certifyPtyRegistrationReplyExit,
  bindPtyRegistrationToken,
  createPtyRegistrationClaim
} from './pty-registration-claim'

it('carries a certified pre-registration exit to its original token and excludes successor incarnations', () => {
  const original = createPtyRegistrationClaim(undefined, 'process-old')
  original.exitedIncarnations.add('process-old')
  original.certifiedExit = { incarnationId: 'process-old', observedAt: 1800000000000 }
  const late = createPtyRegistrationClaim(original, 'process-old', 'launch-old')
  expect([...late.exitedIncarnations]).toEqual(['process-old'])
  expect(late.certifiedExit).toEqual({ incarnationId: 'process-old', observedAt: 1800000000000 })
  expect(bindPtyRegistrationToken(late, 'process-old', 'different-launch')?.launchToken).toBe(
    'launch-old'
  )
  expect(bindPtyRegistrationToken(late, 'process-new', 'launch-new')).toBeUndefined()
  const successor = createPtyRegistrationClaim(late, 'process-new', 'launch-new')
  expect([...successor.exitedIncarnations]).toEqual([])
  expect(successor.certifiedExit).toBeUndefined()
  expect(successor.launchToken).toBe('launch-new')
})

it('settles the original launch claim from its certified reply while refusing another incarnation', () => {
  const original = createPtyRegistrationClaim(undefined, undefined, 'launch-requested')
  const reply = {
    id: 'different-returned-id',
    incarnationId: 'physical-returned',
    exitedBeforeSpawnReply: true as const
  }
  expect(certifyPtyRegistrationReplyExit(original, reply, 1800000000000)).toBe(original)
  expect(original.launchToken).toBe('launch-requested')
  expect(original.certifiedExit).toEqual({
    incarnationId: 'physical-returned',
    observedAt: 1800000000000
  })
  expect(
    certifyPtyRegistrationReplyExit(
      original,
      { ...reply, incarnationId: 'another-process' },
      1800000001000
    )
  ).toBeUndefined()
  const known = createPtyRegistrationClaim(undefined, 'physical-requested', 'launch-known')
  expect(certifyPtyRegistrationReplyExit(known, reply, 1800000000000)).toBeUndefined()
  expect(known.certifiedExit).toBeUndefined()
})
