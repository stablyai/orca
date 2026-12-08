import { describe, expect, it } from 'vitest'
import type { FeishuLocalStatus } from '../../shared/bots/feishu-local'
import { feishuConnectionStatus, type FeishuConnectionStatus } from './feishu-connection-status'

type Input = Parameters<typeof feishuConnectionStatus>[0]
const DEFAULT: Pick<Input, 'needsReview' | 'botActive' | 'deliveryRetry'> = {
  needsReview: false,
  botActive: true,
  deliveryRetry: null
}
const UNPAIRED = { owner: null, awaitingPair: true } as const
const PAIRED = { owner: 'ou_owner', awaitingPair: false } as const

const cases: {
  name: string
  binding: { owner: string | null; awaitingPair: boolean }
  phase: FeishuLocalStatus
  overrides?: Partial<typeof DEFAULT>
  expected: FeishuConnectionStatus
}[] = [
  {
    name: 'holds awaiting-pair while an unpaired listener connects',
    binding: UNPAIRED,
    phase: 'connecting',
    expected: { status: 'awaiting-pair' }
  },
  {
    name: 'holds awaiting-pair while an unpaired listener is ready',
    binding: UNPAIRED,
    phase: 'listening',
    expected: { status: 'awaiting-pair' }
  },
  {
    name: 'surfaces a listener problem beside awaiting-pair',
    binding: UNPAIRED,
    phase: 'permission',
    expected: { status: 'awaiting-pair', listenerStatus: 'permission' }
  },
  {
    name: 'surfaces subscription failures beside awaiting-pair',
    binding: UNPAIRED,
    phase: 'subscription',
    expected: { status: 'awaiting-pair', listenerStatus: 'subscription' }
  },
  {
    name: 'surfaces retries beside awaiting-pair',
    binding: UNPAIRED,
    phase: 'retrying',
    expected: { status: 'awaiting-pair', listenerStatus: 'retrying' }
  },
  {
    name: 'does not rewrite a paired listener phase',
    binding: PAIRED,
    phase: 'permission',
    expected: { status: 'permission' }
  },
  {
    name: 'keeps pairing phases visible once paired',
    binding: PAIRED,
    phase: 'pairing',
    expected: { status: 'pairing' }
  },
  {
    name: 'does not hold awaiting-pair without the flag',
    binding: { owner: null, awaitingPair: false },
    phase: 'listening',
    expected: { status: 'listening' }
  },
  {
    name: 'maps a delivery retry over a ready listener',
    binding: PAIRED,
    phase: 'listening',
    overrides: { deliveryRetry: 'retrying' },
    expected: { status: 'retrying' }
  },
  {
    name: 'keeps credentials-required ahead of review',
    binding: UNPAIRED,
    phase: 'credentials-required',
    overrides: { needsReview: true, botActive: false },
    expected: { status: 'credentials-required' }
  },
  {
    name: 'keeps review ahead of pause and awaiting-pair',
    binding: UNPAIRED,
    phase: 'listening',
    overrides: { needsReview: true, botActive: false },
    expected: { status: 'review' }
  },
  {
    name: 'reports pause ahead of awaiting-pair',
    binding: UNPAIRED,
    phase: 'listening',
    overrides: { botActive: false },
    expected: { status: 'paused' }
  }
]

describe('feishuConnectionStatus', () => {
  it.each(cases)('$name', ({ binding, phase, overrides, expected }) => {
    expect(feishuConnectionStatus({ ...DEFAULT, ...overrides, binding, phase })).toEqual(expected)
  })
})
