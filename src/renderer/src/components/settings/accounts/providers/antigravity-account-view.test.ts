import { describe, expect, it } from 'vitest'
import type { AntigravityAccountState } from '../../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { ProviderRateLimits } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { agyAccountView } from './antigravity-account-view'

function state(overrides: Partial<AntigravityAccountState> = {}): AntigravityAccountState {
  return {
    accounts: [],
    activeAccountId: null,
    selectedAccountId: null,
    currentAccount: {
      email: 'personal@example.test',
      subject: 'personal-sub',
      authMethod: 'consumer',
      identityKnown: true
    },
    ...overrides
  }
}

function reading(
  account: { id: string | null; email: string | null } | undefined
): ProviderRateLimits {
  return {
    provider: 'antigravity',
    session: null,
    weekly: { usedPercent: 42, windowMinutes: 10_080, resetsAt: null, resetDescription: null },
    updatedAt: 1_700_000_000_000,
    error: null,
    status: 'ok',
    usageMetadata: account ? { account } : undefined
  }
}

const unsavedReading = () => reading({ id: null, email: 'personal@example.test' })

describe('agyAccountView unsaved current reading', () => {
  it('shows the live reading stamped for the unsaved login without keying it to a saved account', () => {
    const live = unsavedReading()
    const view = agyAccountView(state(), live, [])
    expect(view.currentReading).toBe(live)
    expect(view.headerLimits).toBe(live)
    expect(view.readings.size).toBe(0)
  })

  it('clears the reading when the native login changed to a different email', () => {
    const live = unsavedReading()
    const view = agyAccountView(
      state({
        currentAccount: {
          email: 'other@example.test',
          subject: 'other-sub',
          authMethod: 'consumer',
          identityKnown: true
        }
      }),
      live,
      []
    )
    expect(view.currentReading).toBeUndefined()
  })

  it('shows nothing after sign-out, while unread, under ADC, or when expired', () => {
    const live = unsavedReading()
    expect(agyAccountView(state({ currentAccount: null }), live, []).currentReading).toBeUndefined()
    expect(
      agyAccountView(
        state({
          currentAccount: {
            email: null,
            subject: null,
            authMethod: '',
            identityKnown: false,
            unread: true
          }
        }),
        live,
        []
      ).currentReading
    ).toBeUndefined()
    expect(agyAccountView(state({ agyAdcAuth: true }), live, []).currentReading).toBeUndefined()
    expect(
      agyAccountView(
        state({
          currentAccount: {
            email: 'personal@example.test',
            subject: 'personal-sub',
            authMethod: 'consumer',
            identityKnown: true,
            expiredAt: 1_700_000_100_000,
            cannotRefresh: true
          }
        }),
        live,
        []
      ).currentReading
    ).toBeUndefined()
  })

  it('ignores readings stamped for a saved account or not stamped at all', () => {
    const saved = reading({ id: 'acc-1', email: 'personal@example.test' })
    const view = agyAccountView(state(), saved, [])
    expect(view.currentReading).toBeUndefined()
    expect(view.readings.get('acc-1')).toBe(saved)
    expect(agyAccountView(state(), reading(undefined), []).currentReading).toBeUndefined()
  })

  it('hides a null-id stamp whose email agy could not resolve', () => {
    expect(
      agyAccountView(state(), reading({ id: null, email: null }), []).currentReading
    ).toBeUndefined()
    expect(
      agyAccountView(state(), reading({ id: null, email: '  ' }), []).currentReading
    ).toBeUndefined()
  })

  it('hides the reading when the reported current login email is missing', () => {
    const live = unsavedReading()
    const noEmail = state({
      currentAccount: {
        email: null,
        subject: 'personal-sub',
        authMethod: 'consumer',
        identityKnown: true
      }
    })
    expect(agyAccountView(noEmail, live, []).currentReading).toBeUndefined()
    const blankEmail = state({
      currentAccount: {
        email: ' ',
        subject: 'personal-sub',
        authMethod: 'consumer',
        identityKnown: true
      }
    })
    expect(agyAccountView(blankEmail, live, []).currentReading).toBeUndefined()
  })

  it('matches the stamped email case- and whitespace-insensitively', () => {
    const live = reading({ id: null, email: ' Personal@Example.Test ' })
    expect(agyAccountView(state(), live, []).currentReading).toBe(live)
  })

  it('hides chat-billed and unverifiable-owner readings', () => {
    const billed = {
      ...unsavedReading(),
      usageMetadata: {
        account: { id: null, email: 'personal@example.test' },
        chatBilledMethod: 'gemini-api-key' as const
      }
    }
    expect(agyAccountView(state(), billed, []).currentReading).toBeUndefined()
    const unverifiable = {
      ...unsavedReading(),
      usageMetadata: {
        account: { id: null, email: 'personal@example.test' },
        unverifiableOwner: true
      }
    }
    expect(agyAccountView(state(), unverifiable, []).currentReading).toBeUndefined()
  })
})
