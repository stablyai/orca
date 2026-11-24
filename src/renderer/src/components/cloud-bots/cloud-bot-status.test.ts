import { describe, expect, it } from 'vitest'
import { cloudBotStateFailureCopy, isStalePolicyRev } from './cloud-bot-status'

const t = (_key: string, fallback: string): string => fallback

describe('turning a cloud bot on: refusals in plain words', () => {
  it('points at the step to fix', () => {
    expect(cloudBotStateFailureCopy({ code: 'setup_required', status: 409 }, t)).toMatch(
      /setup checks/
    )
    expect(cloudBotStateFailureCopy({ code: 'agent_login_required', status: 409 }, t)).toMatch(
      /Claude login/
    )
    expect(cloudBotStateFailureCopy({ code: 'admission_closed', status: 503 }, t)).toBe(
      'Orca Cloud isn’t taking new bot work for this team right now. Try again later.'
    )
  })

  it('reads a stale revision as a reason to re-read, and keeps the server words otherwise', () => {
    expect(isStalePolicyRev({ code: 'policy_rev_conflict', status: 409 })).toBe(true)
    expect(isStalePolicyRev({ code: 'setup_required', status: 409 })).toBe(false)
    expect(
      cloudBotStateFailureCopy({ code: 'forbidden', message: 'needs configure', status: 403 }, t)
    ).toBe('needs configure')
  })

  it('never says plan, paid, billing or enterprise', () => {
    for (const code of [
      'setup_required',
      'agent_login_required',
      'admission_closed',
      'policy_rev_conflict'
    ] as const) {
      expect(cloudBotStateFailureCopy({ code, status: 409 }, t)).not.toMatch(
        /plan|paid|billing|enterprise/i
      )
    }
  })
})
