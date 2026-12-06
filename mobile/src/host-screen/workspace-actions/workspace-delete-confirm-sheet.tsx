import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { folderIdOfSelector } from '../../../../src/shared/workspace/identity/workspace-scope'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { Button } from '../../ui/components/Button'
import { Text } from '../../ui/components/Text'
import { View } from '../../ui/primitives'
import { useWorkspaceDeleteLoss, type WorkspaceDeleteLoss } from './workspace-delete-loss'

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
  onCancel: () => void
  onDelete: () => void
}) {
  const { row, onCancel, onDelete } = props
  const t = useMobileTranslation()
  const loss = useWorkspaceDeleteLoss(props)
  const name = row.displayName || row.repo
  const isFolder = folderIdOfSelector(row.worktreeId) !== undefined
  const line = lossLine(loss, t)
  const detail = lossDetail(loss, t)
  return (
    <View>
      <View className="gap-1 pb-4">
        <Text variant="headline">
          {isFolder
            ? t('hostScreen.deleteConfirm.removeTitle', 'Remove workspace')
            : t('common.delete', 'Delete')}
        </Text>
        <Text variant="subhead" tone="muted">
          {isFolder
            ? t(
                'hostScreen.deleteConfirm.removeFolderMessage',
                'Remove "{{name}}" from Orca? The folder on disk is kept.',
                { name }
              )
            : t(
                'hostScreen.hostScreenOverlays.deleteConfirmMessage',
                'Delete "{{name}}" ({{branch}})?',
                {
                  name,
                  branch: row.branch
                }
              )}
        </Text>
        {row.recipeEnvironment ? (
          <Text variant="subhead" tone="muted">
            {row.recipeEnvironment.destroys === false
              ? t(
                  'hostScreen.hostScreenOverlays.deleteKeepsEnvironment',
                  'The environment "{{environment}}" that Orca created for it keeps running: its recipe has no destroy step.',
                  { environment: row.recipeEnvironment.name }
                )
              : t(
                  'hostScreen.hostScreenOverlays.deleteDestroysEnvironment',
                  'This also destroys the environment "{{environment}}" that Orca created for it, with any uncommitted work and running terminals on it.',
                  { environment: row.recipeEnvironment.name }
                )}
          </Text>
        ) : null}
        {/* Desktop's amber loss line, as plain text: what deleting throws away. */}
        {line ? (
          <Text variant="subhead" tone="warning">
            {line}
          </Text>
        ) : null}
        {detail ? (
          <Text variant="footnote" tone="muted" numberOfLines={2}>
            {detail}
          </Text>
        ) : null}
      </View>
      <View className="flex-row gap-2">
        <Button
          label={t('common.cancel', 'Cancel')}
          variant="secondary"
          onPress={onCancel}
          className="flex-1"
        />
        <Button
          label={isFolder ? t('common.remove', 'Remove') : t('common.delete', 'Delete')}
          variant="destructive"
          onPress={onDelete}
          className="flex-1"
        />
      </View>
    </View>
  )
}
