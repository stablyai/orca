import { describe, expect, it } from 'vitest'
import { CLOUD_BOTS_RUN_WIRE_FIXTURES } from '../../../src/shared/cloud-bots/cloud-bots-run-wire-fixtures'
import { RunDetail } from '../../../src/shared/cloud-bots/cloud-bots-run-wire'
import type { Translate } from '../i18n/mobile-i18n'
import { takenOverFooter, takenOverTaskKeys } from './cloud-bots-takeover'

const t: Translate = (_key, fallback) => fallback
const run = RunDetail.parse(CLOUD_BOTS_RUN_WIRE_FIXTURES.RunDetail[0])
const base = run.workspaces[0]!

function withWorkspace(change: Partial<typeof base>) {
  return { workspaces: [{ ...base, ...change }] }
}

describe('a taken-over task on the phone', () => {
  it('is any task whose workspace a person holds or is taking over', () => {
    const bot = { holder: 'bot', generation: 1 } as const
    const human = { holder: 'human', userId: 'user_requester', generation: 2 } as const
    expect(takenOverTaskKeys(withWorkspace({ takeoverState: 'none', writer: bot }))).toEqual(
      new Set()
    )
    for (const change of [
      { takeoverState: 'active', writer: human },
      { takeoverState: 'fencing', writer: bot },
      { takeoverState: 'none', writer: human }
    ] as const) {
      expect(takenOverTaskKeys(withWorkspace(change))).toEqual(new Set([base.taskKey]))
    }
  })

  it('sends the person to the Orca app on their computer, and says nothing otherwise', () => {
    expect(takenOverFooter(new Set([base.taskKey]), t)).toBe(
      'A task here was taken over. Open its workspace in the Orca app on your computer.'
    )
    expect(takenOverFooter(new Set(), t)).toBeNull()
  })
})
