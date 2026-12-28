import { useEffect, useState } from 'react'
import type { AddRepoDialogHostedController } from '@/components/sidebar/project-admission/host-selection/use-add-repo-hosted-controller'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { useMountedRef } from '@/hooks/useMountedRef'
import { settleEvictedModalData } from '@/store/slices/ui/modal-slot-dismissal'
import AddRepoDialog from '@/components/sidebar/project-admission/dialog/AddRepoDialog'
import NonGitFolderDialog from '@/components/sidebar/project-admission/dialog/NonGitFolderDialog'

/** One menu request owns the scan and its confirmation, including while closing. */
export default function ComposerAddProjectDialog({
  hosted,
  folder,
  onFolderChange
}: {
  hosted: AddRepoDialogHostedController
  folder: Record<string, unknown> | null
  onFolderChange: (folder: Record<string, unknown> | null) => void
}): React.JSX.Element {
  const mounted = useMountedRef()
  const isCurrent = useLatestHandler(() => mounted.current && (hosted.open || folder !== null))
  const [pending, setPending] = useState(false)

  useEffect(() => (folder ? () => settleEvictedModalData(folder) : undefined), [folder])

  if (folder) {
    const onDismiss = () => onFolderChange(null)
    return <NonGitFolderDialog hosted={{ data: folder, pending, onDismiss }} />
  }
  return (
    <AddRepoDialog
      hosted={{
        ...hosted,
        renderPending: (label) => <DelayedLoadingStatus label={label} />,
        folderHandoff: {
          openConfirmation: onFolderChange,
          onCloseAutoFocus: hosted.onCloseAutoFocus,
          onPendingChange(opening) {
            setPending(opening)
            if (!opening && isCurrent()) {
              onFolderChange(null)
            }
          },
          onProjectAdded: (repoId, hostId) =>
            isCurrent() ? hosted.onProjectAdded(repoId, hostId) : undefined
        }
      }}
    />
  )
}
