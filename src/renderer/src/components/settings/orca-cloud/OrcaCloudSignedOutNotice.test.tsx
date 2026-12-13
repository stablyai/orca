// @vitest-environment happy-dom
// Signed out, each Orca Cloud page says what it shows once signed in, with one sign-in button, and
// signing in swaps the row for the same page rather than sending the user somewhere else.

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type { OrcaProfileAuthStatus } from '../../../../../shared/orca-profiles/orca-profiles'

vi.mock('@/components/orca-profiles/use-orca-profile-auth-status-refresh', () => ({
  useOrcaProfileAuthStatusRefresh: () => {}
}))
vi.mock('../cloud-secrets/CloudSecretsSection', () => ({
  CloudSecretsSection: () => <div data-testid="secrets-page">Secrets page</div>
}))

const { OrcaCloudSecretsPane } = await import('./OrcaCloudSettingsPanes')
const { OrcaCloudSignedOutNotice } = await import('./OrcaCloudSignedOutNotice')

const SIGNED_OUT: OrcaProfileAuthStatus = {
  activeProfileId: 'profile-1',
  configured: true,
  state: 'local',
  persistence: 'encrypted'
}

let host: HTMLDivElement
let root: Root

function render(node: React.ReactNode): void {
  act(() => root.render(<TooltipProvider>{node}</TooltipProvider>))
}

const signInButtons = (): HTMLElement[] =>
  [...host.querySelectorAll<HTMLElement>('button')].filter((button) =>
    /sign in/i.test(button.textContent ?? '')
  )

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  vi.unstubAllGlobals()
  act(() => root.unmount())
  host.remove()
  useAppStore.setState({ orcaProfileAuthStatus: null })
})

describe('OrcaCloudSignedOutNotice', () => {
  it('names what the page shows once signed in, with one sign-in button', () => {
    useAppStore.setState({ orcaProfileAuthStatus: SIGNED_OUT })
    render(<OrcaCloudSignedOutNotice scope="secrets" />)
    expect(host.textContent).toContain('secrets for cloud work')
    expect(signInButtons()).toHaveLength(1)
    expect(host.textContent?.match(/sign in/gi)).toHaveLength(1)
  })

  it('says the session expired and offers to sign in again', () => {
    useAppStore.setState({ orcaProfileAuthStatus: { ...SIGNED_OUT, state: 'reconnect-required' } })
    render(<OrcaCloudSignedOutNotice scope="environments" />)
    expect(host.textContent).toContain('Your Orca session expired.')
    expect(host.textContent).toContain('install scripts and builds')
    expect(signInButtons().map((button) => button.textContent)).toEqual(['Sign in again'])
  })

  it('shows the same page once signed in', () => {
    useAppStore.setState({ orcaProfileAuthStatus: SIGNED_OUT })
    render(<OrcaCloudSecretsPane />)
    const notice = host.querySelector('[data-testid="orca-cloud-signed-out"]')
    expect(notice?.getAttribute('data-scope')).toBe('secrets')
    expect(host.querySelector('[data-testid="secrets-page"]')).toBeNull()
    act(() =>
      useAppStore.setState({
        orcaProfileAuthStatus: {
          ...SIGNED_OUT,
          state: 'connected',
          cloud: {
            cloudProfileId: 'cp1',
            userId: 'u1',
            email: 'dev@example.com',
            activeOrgId: 'o1',
            linkedAt: 0
          }
        }
      })
    )
    expect(host.querySelector('[data-testid="orca-cloud-signed-out"]')).toBeNull()
    expect(host.querySelector('[data-testid="secrets-page"]')).not.toBeNull()
  })
})
