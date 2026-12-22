import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { brandName } from '../../../../shared/quibo/branding'
import type { Translate } from '@/i18n/use-translate'
import { HOST_COPY, skillSourceLabel } from '../../../../shared/host-copy/host-copy'
import { ANTIGRAVITY_HOST_COPY } from '../../../../shared/host-copy/antigravity-host-copy'
import { GOOGLE_HOST_COPY } from '../../../../shared/host-copy/google-host-copy'
import { GOOGLE_CREDENTIALS_PAGE } from '../../../../shared/google/google-client-config'
import { HostCopyError } from '../../../../shared/host-copy/host-copy-error'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { SkillDiscoverySource } from '../../../../shared/skills/discovery/skills'
import {
  hostCopyCodeText,
  hostCopyMessageText,
  hostRpcErrorText,
  skillSourceLabelText,
  skillSourceLabelsByEnglish
} from './host-copy-text'

function englishHostCopy(catalog: string): unknown {
  const parsed: { hostCopy?: unknown } = JSON.parse(
    readFileSync(join(process.cwd(), catalog), 'utf8')
  )
  return parsed.hostCopy
}

const zhHant: Record<string, string> = {
  'hostCopy.transcriptUnavailable': '無法取得對話紀錄',
  'hostCopy.antigravityKeychainDenied': 'Orca 遭拒存取鑰匙圈中 agy 的登入資訊。',
  'hostCopy.skillSourceClaudePlugin': 'Claude 外掛 {{plugin}}',
  'hostCopy.skillSourceClaudePlugins': 'Claude 外掛',
  'hostCopy.orcaAccountOrgPolicyInvalid': '此裝置的組織原則無效（{{error}}）。',
  'hostCopy.orcaAccountOrgNotApproved': '此裝置由你的組織管理。'
}
const t: Translate = (key, fallback, options) =>
  (zhHant[key] ?? fallback).replace(/\{\{(\w+)\}\}/g, (_slot, name: string) =>
    String(options?.[name])
  )

function source(fields: Partial<SkillDiscoverySource>): SkillDiscoverySource {
  return {
    id: 's',
    label: 'Claude plugin docs',
    path: '/p',
    sourceKind: 'plugin',
    providers: ['claude'],
    owner: 'claude',
    exists: true,
    ...fields
  }
}

describe('host copy readers', () => {
  it('keeps the catalogs English equal to the host English', () => {
    expect(englishHostCopy('src/renderer/src/i18n/locales/en.json')).toEqual(HOST_COPY)
    expect(englishHostCopy('mobile/src/i18n/locales/en.json')).toEqual(
      // The phone's catalogs hold Quibo's name directly.
      JSON.parse(
        brandName(
          JSON.stringify({
            transcriptUnavailable: HOST_COPY.transcriptUnavailable,
            mcpServerRemoved: HOST_COPY.mcpServerRemoved,
            claudeUnrenderableContent: HOST_COPY.claudeUnrenderableContent,
            commandNotStarted: HOST_COPY.commandNotStarted,
            piDialogTooLarge: HOST_COPY.piDialogTooLarge,
            gitAmInProgress: HOST_COPY.gitAmInProgress,
            noMergeInProgress: HOST_COPY.noMergeInProgress,
            ...ANTIGRAVITY_HOST_COPY,
            orcaAccountOrgPolicyInvalid: HOST_COPY.orcaAccountOrgPolicyInvalid,
            orcaAccountOrgNotApproved: HOST_COPY.orcaAccountOrgNotApproved,
            ...GOOGLE_HOST_COPY
          })
        )
      )
    )
  })

  it('translates a known host sentence and passes any other text through', () => {
    expect(hostCopyMessageText('Transcript unavailable', t)).toBe('無法取得對話紀錄')
    expect(hostCopyMessageText('WSL distro is stopped', t)).toBe('WSL distro is stopped')
  })

  it('translates coded source labels and keeps the English otherwise', () => {
    const coded = source(skillSourceLabel('skillSourceClaudePlugin', { plugin: 'docs' }))
    expect(coded.label).toBe('Claude plugin docs')
    expect(skillSourceLabelText(coded, t)).toBe('Claude 外掛 docs')
    expect(skillSourceLabelText(source(skillSourceLabel('skillSourceClaudePlugins')), t)).toBe(
      'Claude 外掛'
    )
    // Missing params, an unknown code from a newer host, or no code: the host's English.
    expect(skillSourceLabelText(source({ labelCode: 'skillSourceClaudePlugin' }), t)).toBe(
      'Claude plugin docs'
    )
    const newer = Object.assign(source({}), { labelCode: 'skillSourceLater' })
    expect(skillSourceLabelText(newer, t)).toBe('Claude plugin docs')
    expect(skillSourceLabelText(source({}), t)).toBe('Claude plugin docs')
    expect(skillSourceLabelsByEnglish([coded, source({ label: 'Codex home' })], t)).toEqual(
      new Map([['Claude plugin docs', 'Claude 外掛 docs']])
    )
  })
})

describe('Orca account refusals', () => {
  it('translates both refusals by code, carrying the policy error as sent', () => {
    const error = 'Invalid allowedOrgIds value in managed policy.'
    expect(hostCopyCodeText('orcaAccountOrgPolicyInvalid', t, { error })).toBe(
      `此裝置的組織原則無效（${error}）。`
    )
    expect(hostCopyCodeText('orcaAccountOrgNotApproved', t)).toBe('此裝置由你的組織管理。')
  })

  it("keeps the host's English when the policy error is missing", () => {
    expect(hostCopyCodeText('orcaAccountOrgPolicyInvalid', t)).toBeNull()
    expect(hostCopyCodeText('orcaAccountOrgPolicyInvalid', t, { other: 'x' })).toBeNull()
  })
})

describe('hostRpcErrorText', () => {
  function refused(data?: unknown): RuntimeRpcCallError {
    const message = HOST_COPY.antigravityKeychainDenied
    return new RuntimeRpcCallError({
      id: '1',
      ok: false,
      error:
        data === undefined
          ? { code: 'runtime_error', message }
          : { code: 'runtime_error', message, data }
    })
  }

  it('translates a host error by its data.hostCopy code', () => {
    const { data } = new HostCopyError('antigravityKeychainDenied')
    expect(hostRpcErrorText(refused(data), t)).toBe('Orca 遭拒存取鑰匙圈中 agy 的登入資訊。')
  })

  it("keeps the host's English from an older host, an unknown code or a non-RPC error", () => {
    const english = HOST_COPY.antigravityKeychainDenied
    expect(hostRpcErrorText(refused(), t)).toBe(english)
    expect(hostRpcErrorText(refused({ hostCopy: { code: 'newerHostCode' } }), t)).toBe(english)
    expect(hostRpcErrorText(refused({ hostCopy: 'malformed' }), t)).toBe(english)
    expect(hostRpcErrorText(new Error('offline'), t)).toBe('offline')
    expect(hostCopyCodeText(undefined, t)).toBeNull()
  })
})

describe('Google client file refusals', () => {
  const zhClientFile: Record<string, string> = {
    'hostCopy.googleClientFileWebClient': '這是網頁應用程式用戶端。{{steps}}',
    'hostCopy.desktopClientSteps': '開啟「憑證」（{{page}}）。',
    'hostCopy.googleReadinessUnreachable': '無法連線至 Google。'
  }
  const zh: Translate = (key, fallback, options) =>
    (zhClientFile[key] ?? fallback).replace(/\{\{(\w+)\}\}/g, (_slot, name: string) =>
      String(options?.[name])
    )

  it('renders the steps in the UI language with the link from its own constant, never a param', () => {
    const { data } = new HostCopyError('googleClientFileWebClient', {
      steps: 'Open https://evil.example.test instead.'
    })
    const error = new RuntimeRpcCallError({
      id: '1',
      ok: false,
      error: { code: 'runtime_error', message: 'English refusal', data }
    })
    expect(hostRpcErrorText(error, zh)).toBe(
      `這是網頁應用程式用戶端。開啟「憑證」（${GOOGLE_CREDENTIALS_PAGE}）。`
    )
  })

  it('translates the readiness detail by its code', () => {
    expect(hostCopyCodeText('googleReadinessUnreachable', zh)).toBe('無法連線至 Google。')
  })
})
