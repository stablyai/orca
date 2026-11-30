import { describe, expect, it } from 'vitest'
import { codexTurnPermission } from './codex-structured-turn-permission'

describe('codexTurnPermission', () => {
  // A managed policy that allows only auto_review rejects an explicit `user` reviewer on turn/start.
  it('leaves the reviewer to Codex in Full access', () => {
    const connection = { request: async () => ({}) }
    expect(codexTurnPermission({ connection }, 'full-access')).toEqual({
      approvalPolicy: 'never',
      sandboxPolicy: { type: 'dangerFullAccess' }
    })
  })
})
