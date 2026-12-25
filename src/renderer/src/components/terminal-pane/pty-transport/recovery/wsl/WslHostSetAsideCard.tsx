import type React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { openWslHostSetAsideDialog } from '@/runtime/hosts/wsl/wsl-host-set-aside'
import {
  getSetAsideButtonLabel,
  getSetAsideNeededLabel
} from '@/components/wsl-host-set-aside/wsl-host-set-aside-copy'
import { wslHostStatusDetailMessage } from '@/components/sidebar/host-admission/wsl/wsl-host-failure-text'
import { RemoteRuntimeRecoveryCard } from '../../remote-runtime/recovery/RemoteRuntimeRecoveryCard'

/** A pane whose WSL host is held back by an earlier server's files: retries can't get past it. */
export function WslHostSetAsideCard({
  environmentId,
  distro
}: {
  environmentId: string
  distro: string
}): React.JSX.Element {
  const t = useTranslate()
  const status = useAppStoreKey('wslHostStatuses', (statuses) => statuses[environmentId])
  return (
    <RemoteRuntimeRecoveryCard
      icon="stopped"
      data={{ 'data-terminal-wsl-host-set-aside': environmentId }}
      title={distro}
      body={
        (status?.detailCode ? wslHostStatusDetailMessage(status) : null) ??
        getSetAsideNeededLabel(distro, t)
      }
      action={{
        label: getSetAsideButtonLabel(t),
        onClick: () => openWslHostSetAsideDialog({ environmentId, distro })
      }}
    />
  )
}
