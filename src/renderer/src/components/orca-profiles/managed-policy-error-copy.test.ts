import { describe, expect, it } from 'vitest'
import type { Translate } from '@/i18n/use-translate'
import { managedPolicyErrorText } from './managed-policy-error-copy'

const zhHant: Record<string, string> = {
  'orcaProfiles.managedPolicy.errors.invalidOfflineGraceHours':
    'offlineGraceHours 必須是介於 1 到 {{max}} 之間的整數。'
}
const t: Translate = (key, fallback, options) =>
  (zhHant[key] ?? fallback).replace(/\{\{(\w+)\}\}/g, (_slot, name: string) =>
    String(options?.[name])
  )

describe('managedPolicyErrorText', () => {
  it('translates a coded policy error', () => {
    expect(
      managedPolicyErrorText({ error: 'English', errorCode: 'invalid-offline-grace-hours' }, t)
    ).toBe('offlineGraceHours 必須是介於 1 到 720 之間的整數。')
  })

  it('keeps the English of an uncoded read failure', () => {
    expect(managedPolicyErrorText({ error: 'Managed policy file is not valid JSON.' }, t)).toBe(
      'Managed policy file is not valid JSON.'
    )
  })
})
