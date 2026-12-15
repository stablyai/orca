import React from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

type ChecksPanelBranchActionButtonsProps = {
  canPublishBranch: boolean
  reviewShowSyncBranch: boolean
  reviewShowPullBranch: boolean
  reviewShowForcePushBranch: boolean
  forcePushOutline?: boolean
  isPublishingBranch: boolean
  isSyncingBranch: boolean
  isPullingBranch: boolean
  isForcePushingBranch: boolean
  isRemoteOperationActive: boolean
  onPublish: () => Promise<void>
  onSync: () => Promise<void>
  onPull: () => Promise<void>
  onForcePush: () => Promise<void>
}

export function ChecksPanelBranchActionButtons({
  canPublishBranch,
  reviewShowSyncBranch,
  reviewShowPullBranch,
  reviewShowForcePushBranch,
  forcePushOutline,
  isPublishingBranch,
  isSyncingBranch,
  isPullingBranch,
  isForcePushingBranch,
  isRemoteOperationActive,
  onPublish,
  onSync,
  onPull,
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
      {reviewShowPullBranch && (
        <Button
          size="xs"
          disabled={isPullingBranch || isForcePushingBranch || isRemoteOperationActive}
          onClick={() => void onPull()}
        >
          {isPullingBranch
            ? t('checksPanel.pull.pending', 'Pulling…')
            : t('auto.components.right.sidebar.source.control.primary.action.d64292a938', 'Pull')}
        </Button>
      )}
      {reviewShowForcePushBranch && (
        <Button
          size="xs"
          variant={reviewShowPullBranch || forcePushOutline ? 'outline' : undefined}
          disabled={isForcePushingBranch || isPullingBranch || isRemoteOperationActive}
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
