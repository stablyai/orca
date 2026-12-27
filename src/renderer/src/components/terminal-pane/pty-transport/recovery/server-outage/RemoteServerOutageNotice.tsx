import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { CalmStatusView } from '@/runtime/hosts/connections/use-calm-status-reveal'
import { RemoteRuntimeRecoveryCard } from '../../remote-runtime/recovery/RemoteRuntimeRecoveryCard'
import { remoteRuntimeRecoveryCopy } from '../../remote-runtime/recovery/remote-runtime-recovery-copy'
import { selectRemoteServerOutageCause, useRecoveryServerDetails } from './remote-server-outage'
import { useTranslate } from '@/i18n/use-translate'

type OutageNoticeProps = {
  environmentId: string
  reveal: CalmStatusView
}

/** A shared outage notice keeps individual pane banners quiet while visible. */
export function RemoteServerOutageNotice(props: OutageNoticeProps): React.JSX.Element | null {
  return props.reveal.visible ? <VisibleOutageNotice {...props} /> : null
}

function VisibleOutageNotice({ environmentId, reveal }: OutageNoticeProps): React.JSX.Element {
  const t = useTranslate()
  const { serverName, tailscaleHost } = useRecoveryServerDetails(environmentId)
  const cause = useAppStoreKey('remoteServerUpdates', (updates) =>
    selectRemoteServerOutageCause(updates, environmentId)
  )
  const copy = remoteRuntimeRecoveryCopy(cause, serverName, t)
  return (
    <RemoteRuntimeRecoveryCard
      icon="retrying"
      data={{
        'data-remote-server-outage-notice': environmentId,
        'data-terminal-remote-runtime-recovery-cause': cause
      }}
      title={copy.title}
      body={copy.body}
      downSince={reveal.downSince}
      tailscaleHost={cause === 'connection-lost' ? tailscaleHost : null}
    />
  )
}
