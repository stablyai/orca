import type { SshManagedServerStatus } from '../../../../shared/remote-runtime/ssh/ssh-types'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { nodeMirrorRecoveryLabel } from '@/ssh/ssh-host-node-download-copy'
import {
  openNodeMirrorRecovery,
  thisComputerNodeMirrorRecovery
} from '@/ssh/node-dist-mirror-recovery'
import { Button } from '../ui/button'
import { useTranslate } from '@/i18n/use-translate'

export function SshHostNodeMirrorAction({
  targetId,
  status,
  ownerEnvironmentId = null
}: {
  targetId: string
  status: SshManagedServerStatus | undefined
  ownerEnvironmentId?: string | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const configuredMirror = useAppStoreKey('settings', (settings) => settings?.nodeDistMirrorUrl)
  const recovery = thisComputerNodeMirrorRecovery(status, ownerEnvironmentId, configuredMirror)
  if (!recovery) {
    return null
  }
  return (
    <Button
      type="button"
      size="xs"
      variant="outline"
      onClick={() => openNodeMirrorRecovery(targetId, recovery)}
    >
      {nodeMirrorRecoveryLabel(recovery, t)}
    </Button>
  )
}
