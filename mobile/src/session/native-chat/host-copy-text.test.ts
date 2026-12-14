import { describe, expect, it } from 'vitest'
import type { Translate } from '../../i18n/mobile-i18n'
import { HOST_COPY } from '../../../../src/shared/host-copy/host-copy'
import { GOOGLE_CREDENTIALS_PAGE } from '../../../../src/shared/google/google-client-config'
import { hostCopyCodeText, hostCopyMessageText } from './host-copy-text'

const zhHant: Record<string, string> = {
  'hostCopy.mcpServerRemoved': 'Orca 已移除此伺服器。',
  'hostCopy.orcaAccountOrgPolicyInvalid': '此裝置的組織原則無效（{{error}}）。',
  'hostCopy.orcaAccountOrgNotApproved': '此裝置由你的組織管理。'
}
const t: Translate = (key, fallback, options) =>
  (zhHant[key] ?? fallback).replace(/\{\{(\w+)\}\}/g, (_slot, name: string) =>
    String(options?.[name])
  )

describe('hostCopyMessageText', () => {
  it('translates a known host sentence and passes any other text through', () => {
    expect(
      hostCopyMessageText(
        'Orca removed this server. Your next message restarts the chat without it.',
        t
      )
    ).toBe('Orca 已移除此伺服器。')
    expect(hostCopyMessageText('Server not found', t)).toBe('Server not found')
  })
})

describe('hostCopyCodeText for Orca account refusals', () => {
  it('translates both refusals by code, carrying the policy error as sent', () => {
    expect(hostCopyCodeText('orcaAccountOrgPolicyInvalid', t, { error: 'bad policy' })).toBe(
      '此裝置的組織原則無效（bad policy）。'
    )
    expect(hostCopyCodeText('orcaAccountOrgNotApproved', t)).toBe('此裝置由你的組織管理。')
  })

  it("returns null so the host's English shows for a missing param or an unknown code", () => {
    expect(hostCopyCodeText('orcaAccountOrgPolicyInvalid', t)).toBeNull()
    expect(hostCopyCodeText('newerHostCode', t)).toBeNull()
    expect(HOST_COPY.orcaAccountOrgNotApproved).toBe(
      'This device is managed by your organization. Sign in with an account belonging to an approved organization.'
    )
  })
})

describe('hostCopyCodeText for Google sign-in codes', () => {
  it('translates a Google code and keeps null for one this phone does not know', () => {
    const zh: Translate = (key, fallback) =>
      key === 'hostCopy.googleSignInExpired' ? 'Google 登入已過期。' : fallback
    expect(hostCopyCodeText('googleSignInExpired', zh)).toBe('Google 登入已過期。')
    expect(hostCopyCodeText('googleSignInNetwork', zh)).toBe(HOST_COPY.googleSignInNetwork)
    expect(hostCopyCodeText('googleSomethingNewer', zh)).toBeNull()
  })
})

describe('hostCopyCodeText for Google client file and readiness codes', () => {
  it('fills the steps with the link from its own constant', () => {
    const english = hostCopyCodeText('googleClientFileNotJson', (_key, fallback, options) =>
      fallback.replace(/\{\{(\w+)\}\}/g, (_slot, name: string) => String(options?.[name]))
    )
    expect(english).toContain("This isn't a Google client file (it isn't JSON). In Google Cloud")
    expect(english).toContain(`(${GOOGLE_CREDENTIALS_PAGE})`)
    expect(hostCopyCodeText('googleReadinessUnreachable', (_key, fallback) => fallback)).toBe(
      "Couldn't reach Google."
    )
  })
})
