import { toast } from 'sonner'
import type {
  GoogleCookieClearTarget,
  GoogleCookieClearResult
} from '../../../../../shared/browser/cookies/browser-google-cookie-clear'
import { BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY } from '../../../../../shared/browser/runtime/browser-runtime-capabilities'
import { pairingEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type { ConfirmationDialogContextValue } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { translate } from '@/i18n/i18n'
import { translateBrowserSessionProfileLabel } from '@/lib/browser/profiles/browser-session-profile-label'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { relayedCookieClearWarning } from './relayed-cookie-clear-warning'

function remoteGoogleCookieClearAvailable(environmentId: string): boolean {
  const state = useAppStore.getState()
  const pairedId = pairingEnvironmentId(environmentId)
  return (
    state.runtimeEnvironments.some((entry) => entry.id === pairedId) &&
    readRuntimeStatuses()
      .get(environmentId)
      ?.status?.capabilities?.includes(BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY) === true
  )
}

export async function captureGoogleCookieClearTarget(
  hostId: ExecutionHostId,
  profileId: string,
  label: string | undefined,
  resolveServer: boolean,
  pairingRevision: number | undefined
) {
  const parsedHost = parseExecutionHostId(hostId)
  // An SSH host's jars aren't the profile's; Clear cookies covers them.
  if (parsedHost?.kind === 'ssh') {
    return { available: false }
  }
  const environmentId = parsedHost?.kind === 'runtime' ? parsedHost.environmentId : null
  const assertPairingCurrent = (): void => {
    if (
      environmentId &&
      (pairingRevision === undefined ||
        getRuntimeEnvironmentRevision(pairingEnvironmentId(environmentId)) !== pairingRevision)
    ) {
      throw new Error('Google cookie destination changed')
    }
  }
  assertPairingCurrent()
  const targetLabel = translateBrowserSessionProfileLabel(
    label || (profileId === 'default' ? 'Default' : profileId),
    profileId
  )
  const local = await window.api.browser.sessionGoogleCookieClearTarget({
    profileId,
    environmentId,
    pairingRevision
  })
  assertPairingCurrent()
  if (!environmentId || !remoteGoogleCookieClearAvailable(environmentId)) {
    return local ? { available: true, target: { local, label: targetLabel } } : { available: false }
  }
  if (!resolveServer) {
    return { available: true }
  }
  const observation = await appStoreActions.fetchBrowserSessionProfiles(hostId)
  const profile = observation?.profiles.find((entry) => entry.id === profileId)
  if (
    !observation ||
    !profile ||
    !observation.executorRuntimeId ||
    typeof observation.pairingRevision !== 'number' ||
    observation.pairingRevision !== pairingRevision ||
    getRuntimeEnvironmentRevision(pairingEnvironmentId(environmentId)) !== pairingRevision ||
    !remoteGoogleCookieClearAvailable(environmentId)
  ) {
    throw new Error('Google cookie destination changed')
  }
  return {
    available: true,
    target: {
      local: local ?? undefined,
      environmentId,
      profileId,
      label: targetLabel,
      pairingRevision: observation.pairingRevision,
      executorRuntimeId: observation.executorRuntimeId
    }
  }
}

function resultMessage(result: GoogleCookieClearResult, profile: string): string {
  const values = { profile }
  const messages: Record<GoogleCookieClearResult, string> = {
    cleared: translate(
      'browser.googleCookieClear.cleared',
      'Google cookies cleared from {{profile}}.',
      values
    ),
    empty: translate(
      'browser.googleCookieClear.empty',
      'No Google cookies to clear in {{profile}}.',
      values
    ),
    remaining: translate(
      'browser.googleCookieClear.remaining',
      "Some Google cookies couldn't be removed from {{profile}}. Try again.",
      values
    ),
    unverified: translate(
      'browser.googleCookieClear.unverified',
      "Couldn't check Google cookies in {{profile}}. Try again.",
      values
    )
  }
  return messages[result] ?? messages.unverified
}

function clearedOrEmpty(result: GoogleCookieClearResult): boolean {
  return result === 'cleared' || result === 'empty'
}

async function clearStore(
  clear: () => Promise<GoogleCookieClearResult>
): Promise<GoogleCookieClearResult> {
  try {
    const result = await clear()
    return clearedOrEmpty(result) || result === 'remaining' ? result : 'unverified'
  } catch {
    return 'unverified'
  }
}

export async function confirmAndClearGoogleCookies(
  target: GoogleCookieClearTarget,
  confirm: ConfirmationDialogContextValue
): Promise<void> {
  const desktop = target.local
  const server = 'executorRuntimeId' in target ? target : null
  const profileId = 'executorRuntimeId' in target ? target.profileId : target.local.profileId
  const profile = translateBrowserSessionProfileLabel(target.label, profileId)
  const desktopProfile = desktop?.environmentId
    ? translate('browser.googleCookieClear.desktopProfile', '{{profile}} (this computer)', {
        profile
      })
    : profile
  const serverProfile = translate(
    'browser.googleCookieClear.serverProfile',
    '{{profile}} (server)',
    { profile }
  )
  const both = Boolean(desktop && server)
  const scopedProfile = both ? profile : server ? serverProfile : desktopProfile
  const relayWarning = relayedCookieClearWarning(server?.environmentId ?? null, translate)
  if (
    !(await confirm({
      title: translate(
        'browser.googleCookieClear.confirmTitle',
        'Clear Google cookies from {{profile}}?',
        { profile: scopedProfile }
      ),
      description: both
        ? translate(
            'browser.googleCookieClear.confirmBoth',
            'This signs you out of Google in pages on this computer and in streamed pages. Other sites stay signed in.'
          )
        : (relayWarning ??
          translate(
            'browser.googleCookieClear.confirmDescription',
            "You'll be signed out of Google in Orca's browser for this profile. Other sites stay signed in."
          )),
      confirmLabel: translate('browser.googleCookieClear.clear', 'Clear'),
      cancelLabel: translate('browser.googleCookieClear.cancel', 'Cancel'),
      confirmVariant: 'destructive'
    }))
  ) {
    return
  }
  const [localResult, serverResult] = await Promise.all([
    desktop ? clearStore(() => window.api.browser.sessionClearGoogleCookies(desktop)) : null,
    server
      ? clearStore(() =>
          callRuntimeRpc<GoogleCookieClearResult>(
            { kind: 'environment', environmentId: server.environmentId },
            'browser.profileClearGoogleCookies',
            { profileId: server.profileId, executorRuntimeId: server.executorRuntimeId },
            { expectedEnvironmentPairingRevision: server.pairingRevision }
          )
        )
      : null
  ])
  if (
    localResult &&
    serverResult &&
    (!clearedOrEmpty(localResult) || !clearedOrEmpty(serverResult))
  ) {
    const localMessage = resultMessage(localResult, desktopProfile)
    const serverMessage = resultMessage(serverResult, serverProfile)
    if (clearedOrEmpty(localResult)) {
      toast.error(serverMessage, { description: localMessage })
    } else {
      toast.error(localMessage, { description: serverMessage })
    }
    return
  }
  const result =
    localResult === 'cleared' || serverResult === 'cleared'
      ? 'cleared'
      : (localResult ?? serverResult ?? 'unverified')
  const message = resultMessage(result, scopedProfile)
  if (!clearedOrEmpty(result)) {
    toast.error(message)
  } else if (relayWarning) {
    toast.warning(message, { description: relayWarning })
  } else {
    toast.success(message)
  }
}
