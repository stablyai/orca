import type { PhoneAccount, PhoneAccountState } from './phone-account'

// Development only, until the real account lands: `signed-out` or `signed-in` turns the screens on.
const start =
  typeof __DEV__ !== 'undefined' && __DEV__
    ? process.env.EXPO_PUBLIC_ORCA_ACCOUNT_STAND_IN
    : undefined
const PERSON = { email: 'alex@example.com' }
const COMPANY_DOMAIN = '@acme.example'

let state: PhoneAccountState = start
  ? {
      methods: ['apple', 'google', 'github', 'email', 'company'],
      account: start === 'signed-in' ? PERSON : null,
      lastProblem: null
    }
  : 'off'
const listeners = new Set<() => void>()

async function setAccount(account: { email: string } | null): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 600))
  if (typeof state !== 'string') {
    state = { ...state, account }
  }
  for (const listener of listeners) {
    listener()
  }
}

export const standInPhoneAccount: PhoneAccount = {
  getState: () => state,
  subscribe: (listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  signIn: async (request) => {
    if (request.method === 'company' && !request.workEmail.endsWith(COMPANY_DOMAIN)) {
      return 'unknown-company'
    }
    await setAccount(request.method === 'company' ? { email: request.workEmail } : PERSON)
    return 'signed-in'
  },
  signOut: () => setAccount(null),
  previewDeletion: async () => ({
    status: 'ok',
    preview: {
      email: (typeof state !== 'string' && state.account?.email) || PERSON.email,
      blocked: false,
      blockerReason: null,
      teams: []
    }
  }),
  startDeletion: async () => {
    await setAccount(null)
    return { status: 'deleting' }
  }
}
