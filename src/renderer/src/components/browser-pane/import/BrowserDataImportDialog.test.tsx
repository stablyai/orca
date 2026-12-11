// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type {
  OrcaProfileAuthStatus,
  OrcaProfileSummary
} from '../../../../../shared/orca-profiles/orca-profiles'
import { BrowserDataImportDialog } from './BrowserDataImportDialog'
import type { DetectedImportBrowser } from './browser-data-import-model'

vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
}))

const DETECTED_BROWSERS: DetectedImportBrowser[] = [
  {
    family: 'chrome',
    label: 'Google Chrome',
    profiles: [
      { name: 'Person 1', directory: 'Default' },
      { name: 'stably.dev', directory: 'Profile 1', account: 'jinjing@stably.ai' }
    ],
    selectedProfile: 'Default'
  }
]

const CONNECTED_AUTH: OrcaProfileAuthStatus = {
  activeProfileId: 'profile-1',
  configured: true,
  state: 'connected',
  persistence: 'encrypted',
  cloud: {
    cloudProfileId: 'cloud-1',
    userId: 'user-1',
    email: 'jinjing@stably.ai',
    linkedAt: 1
  }
}

const STALE_LINKED_PROFILE: OrcaProfileSummary = {
  id: 'profile-1',
  name: 'Work',
  avatar: { kind: 'initials', initials: 'W', color: 'neutral' },
  kind: 'cloud-linked',
  createdAt: 1,
  updatedAt: 1,
  lastOpenedAt: 1,
  cloud: CONNECTED_AUTH.cloud
}

describe('BrowserDataImportDialog default source profile', () => {
  const originalApi = window.api
  let importSpy: ReturnType<typeof vi.fn>

  beforeEach(() => {
    importSpy = vi.fn().mockResolvedValue({
      ok: true,
      browserFamily: 'chrome',
      browserLabel: 'Google Chrome',
      categories: {}
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub only supplies the import IPC method invoked on submit.
    window.api = {
      ...originalApi,
      browser: {
        ...originalApi?.browser,
        sessionImportDataFromBrowser: importSpy
      }
    } as typeof window.api

    useAppStore.setState({
      activeOrcaProfileId: null,
      orcaProfiles: [],
      orcaProfileAuthStatus: null
    })
  })

  afterEach(() => {
    cleanup()
    window.api = originalApi
  })

  it('defaults to and imports from the browser profile matching the active Orca profile account', async () => {
    useAppStore.setState({
      activeOrcaProfileId: 'profile-1',
      orcaProfiles: [STALE_LINKED_PROFILE],
      orcaProfileAuthStatus: CONNECTED_AUTH
    })

    render(
      <BrowserDataImportDialog
        open
        onOpenChange={() => {}}
        profileId="default"
        detectedBrowsers={DETECTED_BROWSERS}
        detectedBrowsersLoaded
        onFetchDetectedBrowsers={() => {}}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Import' }))

    await waitFor(() => {
      expect(importSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          browserFamily: 'chrome',
          browserProfile: 'Profile 1'
        })
      )
    })
  })

  it('updates the default selection when Orca profile auth hydrates after open', async () => {
    render(
      <BrowserDataImportDialog
        open
        onOpenChange={() => {}}
        profileId="default"
        detectedBrowsers={DETECTED_BROWSERS}
        detectedBrowsersLoaded
        onFetchDetectedBrowsers={() => {}}
      />
    )

    act(() => {
      useAppStore.setState({ orcaProfileAuthStatus: CONNECTED_AUTH })
    })

    fireEvent.click(screen.getByRole('button', { name: 'Import' }))

    await waitFor(() => {
      expect(importSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          browserFamily: 'chrome',
          browserProfile: 'Profile 1'
        })
      )
    })
  })

  it('treats loaded local authStatus as authoritative over stale orcaProfiles cloud metadata', async () => {
    useAppStore.setState({
      activeOrcaProfileId: 'profile-1',
      orcaProfiles: [STALE_LINKED_PROFILE],
      orcaProfileAuthStatus: {
        activeProfileId: 'profile-1',
        configured: true,
        state: 'local',
        persistence: 'none'
      }
    })

    render(
      <BrowserDataImportDialog
        open
        onOpenChange={() => {}}
        profileId="default"
        detectedBrowsers={DETECTED_BROWSERS}
        detectedBrowsersLoaded
        onFetchDetectedBrowsers={() => {}}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Import' }))

    await waitFor(() => {
      expect(importSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          browserFamily: 'chrome',
          browserProfile: 'Default'
        })
      )
    })
  })
})
