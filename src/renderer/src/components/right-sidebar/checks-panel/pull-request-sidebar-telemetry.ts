import { isPullRequestSidebarSampledInstallId } from '#shared/telemetry/schemas/telemetry-pull-request-sidebar-event-schemas'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import type { TelemetrySettings } from '#shared/telemetry/telemetry-settings-types'
import { track } from '@/diagnostics/telemetry/telemetry'
import { useAppStore } from '@/store/index'

export type PullRequestPageSurface = EventProps<'pull_request_page_opened'>['surface']
export type PullRequestPageProvider = EventProps<'pull_request_page_opened'>['provider']
export type PullRequestPageTab = EventProps<'pull_request_page_opened'>['tab']
export type PullRequestPageState = EventProps<'pull_request_page_opened'>['state']
export type PullRequestPageEntry = EventProps<'pull_request_page_opened'>['entry']
export type PullRequestPageAction = EventProps<'pull_request_page_action'>['action']

export type PullRequestSidebarTelemetrySettings =
  | Pick<TelemetrySettings, 'optedIn' | 'installId'>
  | null
  | undefined

export type PullRequestPageOpenedInput = {
  surface: PullRequestPageSurface
  provider: string | null | undefined
  tab: PullRequestPageTab
  state: PullRequestPageState
  hasMultiplePrs: boolean
  entry: PullRequestPageEntry
}

export type PullRequestPageActionInput = {
  surface: PullRequestPageSurface
  provider: string | null | undefined
  tab: PullRequestPageTab
  action: PullRequestPageAction
}

type PullRequestTelemetryOptions = {
  telemetry?: PullRequestSidebarTelemetrySettings
  send?: typeof track
}

function readTelemetrySettings(): PullRequestSidebarTelemetrySettings {
  try {
    return useAppStore.getState().settings?.telemetry
  } catch {
    return undefined
  }
}

export function toPullRequestTelemetryProvider(
  provider: string | null | undefined
): PullRequestPageProvider {
  if (typeof provider !== 'string') {
    return 'unknown'
  }
  switch (provider.trim().toLowerCase()) {
    case 'github':
      return 'github'
    case 'gitlab':
      return 'gitlab'
    case 'bitbucket':
      return 'bitbucket'
    default:
      return 'unknown'
  }
}

function isEligibleTelemetrySettings(telemetry: PullRequestSidebarTelemetrySettings): boolean {
  return telemetry?.optedIn === true && isPullRequestSidebarSampledInstallId(telemetry.installId)
}

function resolveTelemetrySettings(
  options?: PullRequestTelemetryOptions
): PullRequestSidebarTelemetrySettings {
  return options && 'telemetry' in options ? options.telemetry : readTelemetrySettings()
}

/** Renderer gate matching main's 10% install cohort so opted-out and unsampled installs skip IPC. */
export function isPullRequestSidebarTelemetryEligible(
  ...args: [telemetry?: PullRequestSidebarTelemetrySettings]
): boolean {
  return isEligibleTelemetrySettings(args.length > 0 ? args[0] : readTelemetrySettings())
}

export function trackPullRequestPageOpened(
  input: PullRequestPageOpenedInput,
  options?: PullRequestTelemetryOptions
): boolean {
  if (!isEligibleTelemetrySettings(resolveTelemetrySettings(options))) {
    return false
  }
  const send = options?.send ?? track
  try {
    send('pull_request_page_opened', {
      surface: input.surface,
      provider: toPullRequestTelemetryProvider(input.provider),
      tab: input.tab,
      state: input.state,
      has_multiple_prs: Boolean(input.hasMultiplePrs),
      entry: input.entry
    })
    return true
  } catch {
    return false
  }
}

export function trackPullRequestPageAction(
  input: PullRequestPageActionInput,
  options?: PullRequestTelemetryOptions
): boolean {
  if (!isEligibleTelemetrySettings(resolveTelemetrySettings(options))) {
    return false
  }
  const send = options?.send ?? track
  try {
    send('pull_request_page_action', {
      surface: input.surface,
      provider: toPullRequestTelemetryProvider(input.provider),
      tab: input.tab,
      action: input.action
    })
    return true
  } catch {
    return false
  }
}
