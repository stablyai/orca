import { useState } from 'react'
import { AddRepoHostSelector } from './AddRepoHostSelector'
import type { useAddRepoHostSelection } from './use-add-repo-host-selection'
import {
  AddRemoteHostDialog,
  type AddRemoteHostMode
} from '../../host-admission/ssh/AddRemoteHostDialog'
import {
  openWslHostsSetting,
  useWslHostsAcceptNewWork,
  useWslHostsPaused
} from '../../../../runtime/hosts/wsl/use-wsl-hosts-enabled'
import { getWslHostsPausedShortLabel } from '../../host-admission/wsl/wsl-host-row-status'
import { useTranslate } from '../../../../i18n/use-translate'
import { syncSshConfigTargetsPassively } from '@/runtime/hosts/ssh/ssh-config-passive-sync'

export function AddRepoHostSelectorSlot({
  hostSelection,
  onManageHosts
}: {
  hostSelection: ReturnType<typeof useAddRepoHostSelection>
  onManageHosts?: () => void
}) {
  const t = useTranslate()
  const [addRemoteHostMode, setAddRemoteHostMode] = useState<AddRemoteHostMode | null>(null)
  const wslHostsAcceptNewWork = useWslHostsAcceptNewWork()
  const wslHostsPaused = useWslHostsPaused()

  return (
    <>
      <AddRepoHostSelector
        hosts={hostSelection.hostOptions}
        selectedHostId={hostSelection.displayedHostId}
        open={hostSelection.hostSelectorOpen}
        onOpenChange={(open) => {
          hostSelection.setHostSelectorOpen(open)
          if (open) {
            void syncSshConfigTargetsPassively()
          }
        }}
        onSelectHost={(hostId) => void hostSelection.handleSelectAddProjectHost(hostId)}
        onConnectHost={(hostId) => void hostSelection.handleConnectAddProjectHost(hostId)}
        onAddSshHost={() => setAddRemoteHostMode('ssh')}
        onAddRemoteServer={() => setAddRemoteHostMode('server')}
        onAddWslHost={wslHostsAcceptNewWork ? () => setAddRemoteHostMode('wsl') : undefined}
        wslHostsPausedNote={wslHostsPaused ? getWslHostsPausedShortLabel(t) : undefined}
        onOpenWslHostsSetting={openWslHostsSetting}
        onManageHosts={onManageHosts}
      />
      <AddRemoteHostDialog mode={addRemoteHostMode} onOpenChange={setAddRemoteHostMode} />
    </>
  )
}
