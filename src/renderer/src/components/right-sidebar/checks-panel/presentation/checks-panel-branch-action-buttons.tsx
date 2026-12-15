import React from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

type ChecksPanelBranchActionButtonsProps = {
  canPublishBranch: boolean
  reviewShowSyncBranch: boolean
  reviewShowForcePushBranch: boolean
  isPublishingBranch: boolean
  isSyncingBranch: boolean
  isForcePushingBranch: boolean
  isRemoteOperationActive: boolean
  onPublish: () => Promise<void>
  onSync: () => Promise<void>
  onForcePush: () => Promise<void>
}

export function ChecksPanelBranchActionButtons({
  canPublishBranch,
  reviewShowSyncBranch,
  reviewShowForcePushBranch,
  isPublishingBranch,
  isSyncingBranch,
  isForcePushingBranch,
  isRemoteOperationActive,
  onPublish,
  onSync,
  onForcePush
}: ChecksPanelBranchActionButtonsProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {canPublishBranch && (
        <Button
          size="xs"
          disabled={isPublishingBranch || isRemoteOperationActive}
          onClick={() => void onPublish()}
        >
          {isPublishingBranch
            ? t('auto.components.right.sidebar.ChecksPanel.fdb27637f2', 'Publishing…')
            : t('auto.components.right.sidebar.ChecksPanel.6633c7a1fb', 'Publish Branch')}
        </Button>
      )}
      {reviewShowSyncBranch && (
        <Button
          size="xs"
          disabled={isSyncingBranch || isRemoteOperationActive}
          onClick={() => void onSync()}
        >
          {isSyncingBranch
            ? t('auto.components.right.sidebar.ChecksPanel.sync.pending', 'Syncing…')
            : t('auto.components.right.sidebar.ChecksPanel.sync.branch', 'Sync Branch')}
        </Button>
      )}
      {reviewShowForcePushBranch && (
        <Button
          size="xs"
          disabled={isForcePushingBranch || isRemoteOperationActive}
          onClick={() => void onForcePush()}
        >
          {isForcePushingBranch
            ? t('auto.components.right.sidebar.ChecksPanel.force_push.pending', 'Force pushing…')
            : t('auto.components.right.sidebar.ChecksPanel.force_push.branch', 'Force Push')}
        </Button>
      )}
    </>
  )
}
