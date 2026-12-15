import type {
  RemotePairingFailure,
  RemotePairingFailureKind
} from '../../../../shared/remote-runtime/pairing/remote-pairing-verification'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { translateRemotePairingFailureDescription } from '@/lib/remote-pairing/remote-pairing-copy'
import { remoteServerPairingFailureMessage } from '@/lib/remote-pairing/remote-server-pairing-error-copy'
import { DeviceApprovalWaitingNotice } from './DeviceApprovalWaitingNotice'

export type RuntimeHostAccessFailure = Omit<RemotePairingFailure, 'ok'>

function failureTitle(kind: RemotePairingFailureKind, t: Translate = translate): string {
  switch (kind) {
    case 'host-identity-mismatch':
      return t(
        'auto.components.settings.RuntimeHostAccessForm.identityMismatch',
        'The reached Topo host does not match this access link'
      )
    case 'access-link-invalid':
      return t(
        'auto.components.settings.RuntimeHostAccessForm.invalidLink',
        'This access link is no longer valid'
      )
    case 'protocol-incompatible':
      return t(
        'auto.components.settings.RuntimeHostAccessForm.incompatible',
        'Topo versions are not compatible'
      )
    case 'connection-interrupted':
      return t(
        'auto.components.settings.RuntimeHostAccessForm.interrupted',
        'Connection interrupted'
      )
    case 'environment-save-failed':
      return t(
        'auto.components.settings.RuntimeHostAccessForm.saveFailed',
        'Could not save the host'
      )
    case 'different-server':
      return t(
        'auto.components.settings.RuntimeHostAccessForm.differentServer',
        'This link is for a different server'
      )
    case 'host-unreachable':
      return t('auto.components.settings.RuntimeHostAccessForm.unavailable', 'Host unavailable')
    case 'device-approval-pending':
      return t(
        'auto.components.settings.RuntimeHostAccessForm.approvalPending',
        'Waiting for approval'
      )
    case 'device-approval-denied':
      return t(
        'auto.components.settings.RuntimeHostAccessForm.approvalDenied',
        'The other host denied this device'
      )
    case 'device-approval-expired':
      return t(
        'auto.components.settings.RuntimeHostAccessForm.approvalExpired',
        'The approval request expired'
      )
  }
}

export function RuntimeHostAccessFailureAlert({
  id,
  failure,
  endpoint
}: {
  id: string
  failure: RuntimeHostAccessFailure
  endpoint: string | null
}): React.JSX.Element {
  const t = useTranslate()
  if (failure.kind === 'device-approval-pending' && failure.approval) {
    return (
      <div id={id}>
        <DeviceApprovalWaitingNotice approvalCode={failure.approval.approvalCode} />
      </div>
    )
  }
  return (
    <div
      id={id}
      role="alert"
      className="space-y-1 rounded-md border border-destructive/50 p-3 wrap-anywhere"
    >
      <div className="text-sm font-medium text-destructive">{failureTitle(failure.kind, t)}</div>
      <p className="text-xs text-muted-foreground">
        {failure.kind === 'environment-save-failed'
          ? remoteServerPairingFailureMessage(failure)
          : translateRemotePairingFailureDescription(failure.kind, endpoint, t)}
      </p>
    </div>
  )
}
