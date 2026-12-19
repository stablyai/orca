// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { OrcaProfileAuthStatus } from '../../../../../../shared/orca-profiles/orca-profiles'
import { OrcaAccountSettingsPane } from './OrcaAccountSettingsPane'

const SIGNED_IN_AUTH: OrcaProfileAuthStatus = {
  activeProfileId: 'local-default',
  configured: true,
  state: 'connected',
  persistence: 'encrypted',
  cloud: {
    cloudProfileId: 'cloud-1',
    userId: 'user-1',
    email: 'pat@example.com',
    displayName: 'Pat Rivera',
    linkedAt: 1
  }
}

beforeEach(() => {
  vi.stubGlobal('api', {
    orcaProfiles: {
      authStatus: vi.fn().mockResolvedValue(SIGNED_IN_AUTH)
    }
  })
  useAppStore.setState({ orcaProfileAuthStatus: SIGNED_IN_AUTH, orcaProfileAuthStatusError: null })
})

afterEach(() => {
  cleanup()
  useAppStore.setState({ orcaProfileAuthStatus: null, orcaProfileAuthStatusError: null })
  vi.unstubAllGlobals()
})

describe('OrcaAccountSettingsPane', () => {
  it('shows the signed-in account details and sign-out button without a Connected pill', async () => {
    render(<OrcaAccountSettingsPane />)

    expect(await screen.findByText('Pat Rivera')).toBeTruthy()
    expect(screen.getByText('pat@example.com')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy()
    expect(screen.queryByText('Connected')).toBeNull()
  })
})
