import { useEffect, useRef, useState } from 'react'
import { Text } from 'react-native'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { ConfirmContent } from '../../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import {
  deleteLossAllowsForce,
  isFolderWorkspaceRemoval,
  useWorkspaceDeleteLoss,
  type WorkspaceDeleteLoss
} from './workspace-delete-loss'
import { losesCloudVm, rememberCloudVmAnswer, useCloudVmLoss } from './workspace-cloud-vm-loss'
import { spacing, type, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { shortBranchName } from '../../worktree/row-presentation/worktree-display-name'

type Translate = ReturnType<typeof useMobileTranslation>

/** Desktop's loss line: what deleting this worktree throws away, or null when nothing is at risk. */
function lossLine(loss: WorkspaceDeleteLoss, t: Translate): string | null {
  if (loss.kind !== 'known') {
    return null
  }
  const changes =
    loss.changeCount > 0
      ? t('hostScreen.deleteConfirm.changes', '{{count}} uncommitted changes', {
          count: loss.changeCount,
          defaultValue_one: '{{count}} uncommitted change'
        })
      : null
  const ignored = (loss.ignoredFiles?.count ?? 0) > 0
  if (changes && ignored) {
    return t(
      'hostScreen.deleteConfirm.changesAndIgnoredLost',
      '{{what}} and ignored files will be lost',
      {
        what: changes
      }
    )
  }
  if (changes) {
    return t('hostScreen.deleteConfirm.lost', '{{what}} will be lost', { what: changes })
  }
  return ignored ? t('hostScreen.deleteConfirm.ignoredLost', 'Ignored files will be lost') : null
}

function lossDetail(loss: WorkspaceDeleteLoss, t: Translate): string | null {
  if (loss.kind === 'checking') {
    return t('hostScreen.deleteConfirm.checking', 'Checking for changes…')
  }
  if (loss.kind === 'unchecked') {
    return t('hostScreen.deleteConfirm.unchecked', 'Changes could not be checked')
  }
  const files = loss.kind === 'known' ? loss.ignoredFiles : null
  if (!files || files.samplePaths.length === 0) {
    // A scan cut short by a time, size or git limit leaves the rest unknown, never safe.
    return files?.complete === false
      ? t('hostScreen.deleteConfirm.ignoredUnchecked', 'Ignored files could not be fully checked')
      : null
  }
  const names = files.samplePaths.join(', ')
  const more = files.count - files.samplePaths.length
  if (!files.complete) {
    return t('hostScreen.deleteConfirm.ignoredNamesMore', '{{names}} and more', { names })
  }
  return more > 0
    ? t('hostScreen.deleteConfirm.ignoredNamesCount', '{{names}} +{{value0}}', {
        names,
        value0: more
      })
    : names
}

/** The delete confirm: a folder row only leaves Orca; a worktree first says what it loses, as desktop does. */
export function WorkspaceDeleteConfirmSheet(props: {
  row: Worktree
  hostId: string
  rowClient: RpcClient | null
  routeHost: ExecutionHostId | undefined
  computer?: string
  onCancel: () => void
  onDelete: (force: boolean) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const { row, onCancel, onDelete } = props
  const t = useMobileTranslation()
  const loss = useWorkspaceDeleteLoss(props)
  const answer = useCloudVmLoss(props)
  // The VM's other workspaces can go while the sheet is open, so Delete asks it again.
  const [pressed, setPressed] = useState<'asking' | 'lost' | null>(null)
  const cloudVm = pressed === 'lost' ? 'lost' : answer
  const isOpen = useRef(true)
  useEffect(() => {
    isOpen.current = true
    return () => {
      isOpen.current = false
    }
  }, [])
  const confirm = async () => {
    if (cloudVm === 'kept') {
      setPressed('asking')
      const lost = await losesCloudVm(props.rowClient, row)
      if (!isOpen.current) {
        return
      }
      setPressed(lost ? 'lost' : null)
      if (lost) {
        return
      }
    }
    rememberCloudVmAnswer(props.hostId, row, cloudVm === 'lost')
    onDelete(deleteLossAllowsForce(loss, row))
  }
  const name = row.displayName || row.repo
  const isFolder = isFolderWorkspaceRemoval(row)
  const line = lossLine(loss, t)
  const detail = lossDetail(loss, t)
  return (
    <ConfirmContent
      title={
        isFolder
          ? t('hostScreen.deleteConfirm.removeTitle', 'Remove workspace')
          : t('common.delete', 'Delete')
      }
      message={[
        isFolder
          ? t(
              'hostScreen.deleteConfirm.removeFolderMessage',
              'Remove "{{name}}" from Orca? The folder on disk is kept.',
              { name }
            )
          : t(
              'hostScreen.hostScreenOverlays.deleteConfirmMessage',
              'Delete "{{name}}" ({{branch}})?',
              { name, branch: shortBranchName(row.branch) }
            ),
        props.computer ?? '',
        row.recipeEnvironment?.destroys === false
          ? t(
              'hostScreen.hostScreenOverlays.deleteKeepsEnvironment',
              'The environment "{{environment}}" that Orca created for it keeps running: its recipe has no destroy step.',
              { environment: row.recipeEnvironment.name }
            )
          : ''
      ]}
      details={
        <>
          {cloudVm === 'none' ? null : (
            // Its place is kept while it isn't said, so the sheet keeps its size.
            <Text
              style={[styles.cloudVm, cloudVm !== 'lost' && styles.unsaid]}
              aria-hidden={cloudVm !== 'lost'}
            >
              {t(
                'hostScreen.deleteConfirm.cloudVmLost',
                'This also deletes its cloud VM. Anything you haven’t pushed will be lost.'
              )}
            </Text>
          )}
          {line ? <Text style={styles.loss}>{line}</Text> : null}
          {detail ? (
            <Text style={styles.detail} numberOfLines={2}>
              {detail}
            </Text>
          ) : null}
          {loss.kind === 'known' && loss.ignoredFiles?.archiveHookOnlyInCheckout ? (
            <Text style={styles.detail}>
              {t(
                'hostScreen.deleteConfirm.archiveHookOnlyInCheckout',
                "The archive script won't run: it's in the checkout's orca.yaml, but the project root has no orca.yaml."
              )}
            </Text>
          ) : null}
        </>
      }
      detailsId={`${cloudVm}\n${loss.kind}\n${line}\n${detail}`}
      confirmLabel={isFolder ? t('common.remove', 'Remove') : t('common.delete', 'Delete')}
      confirmInSheet={{
        ready: loss.kind !== 'checking' && cloudVm !== 'checking' && pressed !== 'asking',
        busy: false
      }}
      destructive
      onConfirm={() => void confirm()}
      onCancel={onCancel}
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  // Reads on from the question above it.
  cloudVm: {
    ...type.footnote,
    color: colors.textSecondary,
    marginTop: spacing.xs,
    paddingHorizontal: spacing.lg
  },
  unsaid: { opacity: 0 },
  // Desktop's amber loss line, as plain text: what deleting throws away.
  loss: {
    ...type.footnote,
    color: colors.statusAmberText,
    marginTop: spacing.xs,
    paddingHorizontal: spacing.lg
  },
  detail: {
    fontSize: typography.metaSize,
    lineHeight: 16,
    color: colors.textMuted,
    marginTop: spacing.xs,
    paddingHorizontal: spacing.lg
  }
}))
