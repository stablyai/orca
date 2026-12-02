import { describe, expect, it } from 'vitest'
import { cloudBotStateFailureCopy, isStalePolicyRev } from './cloud-bot-status'
import { cloudBotsFailureCopy } from './cloud-bots-call'

const t = (_key: string, fallback: string, options?: Record<string, unknown>): string =>
  fallback.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(options?.[name] ?? ''))

describe('turning a cloud bot on: refusals in plain words', () => {
  it('points at the step to fix', () => {
    expect(cloudBotStateFailureCopy({ code: 'setup_required', status: 409 }, 'Claude', t)).toMatch(
      /setup checks/
    )
    expect(
      cloudBotStateFailureCopy({ code: 'agent_login_required', status: 409 }, 'Claude', t)
    ).toMatch(/Claude login/)
    expect(cloudBotStateFailureCopy({ code: 'admission_closed', status: 503 }, 'Claude', t)).toBe(
      'Orca Cloud isn’t taking new bot work for this team right now. Try again later.'
    )
  })

  it('names the login the bot’s own harness runs on', () => {
    expect(
      cloudBotStateFailureCopy({ code: 'agent_login_required', status: 409 }, 'Codex', t)
    ).toBe('It needs a member’s Codex login first. Use yours or ask a member under Agent login.')
  })

  it('reads a stale revision as a reason to re-read, and keeps the server words otherwise', () => {
    expect(isStalePolicyRev({ code: 'policy_rev_conflict', status: 409 })).toBe(true)
    expect(isStalePolicyRev({ code: 'setup_required', status: 409 })).toBe(false)
    expect(
      cloudBotStateFailureCopy(
        { code: 'forbidden', message: 'needs configure', status: 403 },
        'Claude',
        t
      )
    ).toBe('needs configure')
  })

  it('never says plan, paid, billing or enterprise', () => {
    for (const code of [
      'setup_required',
      'agent_login_required',
      'admission_closed',
      'policy_rev_conflict'
    ] as const) {
      expect(cloudBotStateFailureCopy({ code, status: 409 }, 'Claude', t)).not.toMatch(
        /plan|paid|billing|enterprise/i
      )
    }
  })

  it('reads a code this build does not know (the wire fallback) as the shared copy', () => {
    const failure = { code: 'unknown', message: 'Something new', status: 400 } as const
    expect(cloudBotStateFailureCopy(failure, 'Claude', t)).toBe(cloudBotsFailureCopy(failure, t))
  })
})
