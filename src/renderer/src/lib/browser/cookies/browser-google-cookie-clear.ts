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
  remote: boolean,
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
  if (local !== null) {
    return {
      available: true,
      target: { local, label: targetLabel }
    }
  }
  if (!environmentId || !remoteGoogleCookieClearAvailable(environmentId)) {
    return { available: false }
  }
  if (!remote) {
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
    return { available: false }
  }
  return {
    available: true,
    target: {
      environmentId,
      profileId,
      label: targetLabel,
      pairingRevision: observation.pairingRevision,
      executorRuntimeId: observation.executorRuntimeId
    }
  }
}

export async function confirmAndClearGoogleCookies(
  target: GoogleCookieClearTarget,
  confirm: ConfirmationDialogContextValue
): Promise<void> {
  const profileId = 'local' in target ? target.local.profileId : target.profileId
  const relayWarning =
    'local' in target ? null : relayedCookieClearWarning(target.environmentId, translate)
  const values = {
    profile: translateBrowserSessionProfileLabel(
      target.label || (profileId === 'default' ? 'Default' : 'Browser profile'),
      profileId
    )
  }
  if (
    !(await confirm({
      title: translate(
        'browser.googleCookieClear.confirmTitle',
        'Clear Google cookies from {{profile}}?',
        values
      ),
      description:
        relayWarning ??
        translate(
          'browser.googleCookieClear.confirmDescription',
          "You'll be signed out of Google in Orca's browser for this profile. Other sites stay signed in."
        ),
      confirmLabel: translate('browser.googleCookieClear.clear', 'Clear'),
      cancelLabel: translate('browser.googleCookieClear.cancel', 'Cancel'),
      confirmVariant: 'destructive'
    }))
  ) {
    return
  }
  let result: GoogleCookieClearResult = 'unverified'
  try {
    result =
      'local' in target
        ? await window.api.browser.sessionClearGoogleCookies(target.local)
        : await callRuntimeRpc<GoogleCookieClearResult>(
            { kind: 'environment', environmentId: target.environmentId },
            'browser.profileClearGoogleCookies',
            { profileId: target.profileId, executorRuntimeId: target.executorRuntimeId },
            {
              expectedEnvironmentPairingRevision: target.pairingRevision
            }
          )
  } catch {
    /* The result below also covers a disconnected or replaced destination. */
  }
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
      "Couldn't check {{profile}}'s Google cookies. Try again.",
      values
    )
  }
  const message = messages[result] ?? messages.unverified
  if (result !== 'cleared' && result !== 'empty') {
    toast.error(message)
  } else if (relayWarning) {
    toast.warning(message, { description: relayWarning })
  } else {
    toast.success(message)
  }
}
