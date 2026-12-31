// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { isPullRequestSidebarSampledInstallId } from '#shared/telemetry/schemas/telemetry-pull-request-sidebar-event-schemas'
import { useAppStore } from '@/store/index'
import {
  isPullRequestSidebarTelemetryEligible,
  toPullRequestTelemetryProvider,
  trackPullRequestPageAction,
  trackPullRequestPageOpened,
  type PullRequestPageAction,
  type PullRequestPageActionInput,
  type PullRequestPageEntry,
  type PullRequestPageOpenedInput,
  type PullRequestPageProvider,
  type PullRequestPageState,
  type PullRequestPageSurface,
  type PullRequestPageTab,
  type PullRequestSidebarTelemetrySettings
} from './pull-request-sidebar-telemetry'

function findInstallId(wantSampled: boolean): string {
  for (let i = 0; i < 5_000; i += 1) {
    const candidate = `11111111-1111-4111-8111-${String(i).padStart(12, '0')}`
    if (isPullRequestSidebarSampledInstallId(candidate) === wantSampled) {
      return candidate
    }
  }
  throw new Error(`Could not find installId with sampled=${String(wantSampled)}`)
}

const SAMPLED_INSTALL_ID = findInstallId(true)
const UNSAMPLED_INSTALL_ID = findInstallId(false)

const OPEN_INPUT: PullRequestPageOpenedInput = {
  surface: 'sidebar' satisfies PullRequestPageSurface,
  provider: 'GitHub',
  tab: 'overview' satisfies PullRequestPageTab,
  state: 'open' satisfies PullRequestPageState,
  hasMultiplePrs: true,
  entry: 'tab_click' satisfies PullRequestPageEntry
}

const ACTION_INPUT: PullRequestPageActionInput = {
  surface: 'editor_tab',
  provider: 'gitlab',
  tab: 'changes',
  action: 'toggle_viewed' satisfies PullRequestPageAction
}

describe('pull request sidebar telemetry sender', () => {
  const originalSettings = useAppStore.getState().settings
  const originalWindowApi = window.api
  let telemetryTrackMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    telemetryTrackMock = vi.fn(() => Promise.resolve(true))
    Object.defineProperty(window, 'api', {
      configurable: true,
      writable: true,
      value: { ...originalWindowApi, telemetryTrack: telemetryTrackMock }
    })
    useAppStore.setState({ settings: originalSettings })
  })

  afterEach(() => {
    Object.defineProperty(window, 'api', {
      configurable: true,
      writable: true,
      value: originalWindowApi
    })
    useAppStore.setState({ settings: originalSettings })
    vi.restoreAllMocks()
  })

  it('normalizes provider values to the closed enum', () => {
    const cases: [string | null | undefined, PullRequestPageProvider][] = [
      ['github', 'github'],
      [' GitHub ', 'github'],
      ['gitlab', 'gitlab'],
      ['GITLAB', 'gitlab'],
      ['bitbucket', 'bitbucket'],
      ['BitBucket', 'bitbucket'],
      ['azure_devops', 'unknown'],
      ['gitea', 'unknown'],
      ['https://github.com/stablyai/orca', 'unknown'],
      ['', 'unknown'],
      [null, 'unknown'],
      [undefined, 'unknown']
    ]
    for (const [raw, expected] of cases) {
      expect(toPullRequestTelemetryProvider(raw)).toBe(expected)
    }
  })

  it('sends nothing when telemetry is opted out, undecided, or missing', () => {
    const blocked: PullRequestSidebarTelemetrySettings[] = [
      { optedIn: false, installId: SAMPLED_INSTALL_ID },
      { optedIn: null, installId: SAMPLED_INSTALL_ID },
      { optedIn: undefined, installId: SAMPLED_INSTALL_ID },
      { optedIn: true, installId: '' },
      null,
      undefined
    ]
    for (const telemetry of blocked) {
      expect(isPullRequestSidebarTelemetryEligible(telemetry)).toBe(false)
      expect(trackPullRequestPageOpened(OPEN_INPUT, { telemetry })).toBe(false)
      expect(trackPullRequestPageAction(ACTION_INPUT, { telemetry })).toBe(false)
    }
    expect(telemetryTrackMock).not.toHaveBeenCalled()
  })

  it('treats explicit undefined telemetry override as ineligible even when store is sampled', () => {
    const baseSettings = originalSettings ?? getDefaultSettings('/home')
    useAppStore.setState({
      settings: {
        ...baseSettings,
        telemetry: {
          optedIn: true,
          installId: SAMPLED_INSTALL_ID,
          existedBeforeTelemetryRelease: false
        }
      }
    })

    expect(isPullRequestSidebarTelemetryEligible(undefined)).toBe(false)
    expect(trackPullRequestPageOpened(OPEN_INPUT, { telemetry: undefined })).toBe(false)
    expect(trackPullRequestPageAction(ACTION_INPUT, { telemetry: undefined })).toBe(false)
    expect(telemetryTrackMock).not.toHaveBeenCalled()

    expect(isPullRequestSidebarTelemetryEligible()).toBe(true)
    expect(trackPullRequestPageOpened(OPEN_INPUT, {})).toBe(true)
    expect(trackPullRequestPageAction(ACTION_INPUT, {})).toBe(true)
    expect(telemetryTrackMock).toHaveBeenCalledTimes(2)
  })

  it('consistently sends for sampled installs and suppresses for unsampled installs', () => {
    const baseSettings = originalSettings ?? getDefaultSettings('/home')
    const setInstall = (installId: string) =>
      useAppStore.setState({
        settings: {
          ...baseSettings,
          telemetry: { optedIn: true, installId, existedBeforeTelemetryRelease: false }
        }
      })

    setInstall(UNSAMPLED_INSTALL_ID)
    for (let i = 0; i < 5; i += 1) {
      expect(isPullRequestSidebarTelemetryEligible()).toBe(false)
      expect(trackPullRequestPageOpened(OPEN_INPUT)).toBe(false)
      expect(trackPullRequestPageAction(ACTION_INPUT)).toBe(false)
    }
    expect(telemetryTrackMock).not.toHaveBeenCalled()

    setInstall(SAMPLED_INSTALL_ID)
    for (let i = 0; i < 3; i += 1) {
      expect(isPullRequestSidebarTelemetryEligible()).toBe(true)
      expect(trackPullRequestPageOpened(OPEN_INPUT)).toBe(true)
      expect(trackPullRequestPageAction(ACTION_INPUT)).toBe(true)
    }
    expect(telemetryTrackMock).toHaveBeenCalledTimes(6)
    expect(telemetryTrackMock).toHaveBeenNthCalledWith(1, 'pull_request_page_opened', {
      surface: 'sidebar',
      provider: 'github',
      tab: 'overview',
      state: 'open',
      has_multiple_prs: true,
      entry: 'tab_click'
    })
    expect(telemetryTrackMock).toHaveBeenNthCalledWith(2, 'pull_request_page_action', {
      surface: 'editor_tab',
      provider: 'gitlab',
      tab: 'changes',
      action: 'toggle_viewed'
    })
  })

  it('swallows synchronous and asynchronous track failures without throwing', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const sampled: PullRequestSidebarTelemetrySettings = {
      optedIn: true,
      installId: SAMPLED_INSTALL_ID
    }
    telemetryTrackMock.mockImplementationOnce(() => {
      throw new Error('bridge threw synchronously')
    })
    expect(() => trackPullRequestPageOpened(OPEN_INPUT, { telemetry: sampled })).not.toThrow()

    telemetryTrackMock.mockImplementationOnce(() => Promise.reject(new Error('ipc rejected')))
    expect(() => trackPullRequestPageAction(ACTION_INPUT, { telemetry: sampled })).not.toThrow()
    await Promise.resolve()

    const throwingSend = vi.fn(() => {
      throw new Error('sender failed')
    })
    expect(trackPullRequestPageOpened(OPEN_INPUT, { telemetry: sampled, send: throwingSend })).toBe(
      false
    )
    expect(
      trackPullRequestPageAction(ACTION_INPUT, { telemetry: sampled, send: throwingSend })
    ).toBe(false)
    expect(throwingSend).toHaveBeenCalledTimes(2)
    expect(warnSpy).toHaveBeenCalled()
  })
})
