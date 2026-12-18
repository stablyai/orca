// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { TopoProfileAuthStatus } from '../../../../../../shared/topo-profiles/topo-profiles'
import { TopoAccountSettingsPane } from './TopoAccountSettingsPane'

const SIGNED_IN_AUTH: TopoProfileAuthStatus = {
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
    topoProfiles: {
      authStatus: vi.fn().mockResolvedValue(SIGNED_IN_AUTH)
    }
  })
  useAppStore.setState({ topoProfileAuthStatus: SIGNED_IN_AUTH, topoProfileAuthStatusError: null })
})

afterEach(() => {
  cleanup()
  useAppStore.setState({ topoProfileAuthStatus: null, topoProfileAuthStatusError: null })
  vi.unstubAllGlobals()
})

describe('TopoAccountSettingsPane', () => {
  it('shows the signed-in account details and sign-out button without a Connected pill', async () => {
    render(<TopoAccountSettingsPane />)

    expect(await screen.findByText('Pat Rivera')).toBeTruthy()
    expect(screen.getByText('pat@example.com')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy()
    expect(screen.queryByText('Connected')).toBeNull()
  })
})
