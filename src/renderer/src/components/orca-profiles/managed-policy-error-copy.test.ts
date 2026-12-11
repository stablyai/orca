import { describe, expect, it } from 'vitest'
import { managedPolicyErrorText } from './managed-policy-error-copy'

const zhHant: Record<string, string> = {
  'orcaProfiles.managedPolicy.errors.invalidOfflineGraceHours':
    'offlineGraceHours 必須是介於 1 到 {{max}} 之間的整數。'
}
const t = ((key: string, fallback: string, values?: Record<string, unknown>) =>
  (zhHant[key] ?? fallback).replace(/\{\{(\w+)\}\}/g, (_slot, name: string) =>
    String(values?.[name])
  )) as Parameters<typeof managedPolicyErrorText>[1]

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
