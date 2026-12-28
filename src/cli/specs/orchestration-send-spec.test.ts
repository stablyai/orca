import { describe, expect, it } from 'vitest'
import { ORCHESTRATION_SEND_COMMAND_SPEC } from './orchestration-send-spec'

describe('orchestration send help', () => {
  it('describes the bot chat default both outside and inside a shared group', () => {
    const notes = ORCHESTRATION_SEND_COMMAND_SPEC.notes.join('\n')
    expect(notes).toContain('Home Chat outside a shared group')
    expect(notes).toContain('chat in that group inside a shared group')
    expect(notes).not.toContain('Without --chat it lands in the Home Chat, whoever')
  })
})
