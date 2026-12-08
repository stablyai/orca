import { useState } from 'react'
import { Text, View } from 'react-native'
import { HardDrive } from 'lucide-react-native'
import { ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { formatBytes } from '../../../src/shared/text/format-bytes'
import type { SpaceReclaimCandidate } from '../../../src/shared/workspace-disk-space/space-reclaim-types'
import {
  SPACE_RECLAIM_GROUP_ORDER,
  spaceReclaimCandidateName,
  spaceReclaimGroupTitle,
  spaceReclaimReasonText
} from '../../../src/shared/workspace-disk-space/space-reclaim-labels'
import { MobileReclaimDiskBar } from './MobileFleetLowDisk'
import type { FleetReclaimState } from './use-mobile-fleet-reclaim'

type Translate = ReturnType<typeof useMobileTranslation>

function needsAck(candidate: SpaceReclaimCandidate): boolean {
  return candidate.action === 'remove-unmanaged'
}

function actionLabel(candidate: SpaceReclaimCandidate, t: Translate): string {
  return candidate.action === 'clear-cache'
    ? t('workspaceSpace.reclaim.action.clear', 'Clear')
    : candidate.action === 'remove-worktree'
      ? t('workspaceSpace.reclaim.action.removeWorktree', 'Remove worktree')
      : t('workspaceSpace.reclaim.action.remove', 'Remove')
}

function sizeText(bytes: number | null): string {
  return bytes === null ? '—' : formatBytes(bytes)
}

/** Free up space on one host: its disk, then what may go grouped by why, each removal confirmed.
 *  Folders Orca does not manage are offered only after the switch; kept work is never offered. */
export function MobileFleetReclaim({
  state,
  hostName,
  busyIds,
  onApply
}: {
  state: FleetReclaimState
  hostName: string
  busyIds: ReadonlySet<string>
  onApply: (candidate: SpaceReclaimCandidate) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const [offerUnmanaged, setOfferUnmanaged] = useState(false)
  const [confirming, setConfirming] = useState<SpaceReclaimCandidate | null>(null)
  if (state.kind !== 'scanned') {
    return (
      <MobileStateView
        icon={HardDrive}
        loading={state.kind === 'loading'}
        title={
          state.kind === 'loading'
            ? t('workspaceSpace.reclaim.scanningLong', 'Measuring idle worktrees and caches…')
            : state.kind === 'old'
              ? t('workspaceSpace.reclaim.needsUpdate', 'Space on {{host}} needs an Orca update', {
                  host: hostName
                })
              : t('fleet.usage.error', 'The host did not answer: {{reason}}', {
                  reason: state.message
                })
        }
      />
    )
  }
  const { candidates, disk } = state.result
  const hasUnmanaged = candidates.some(needsAck)
  const pressable = (candidate: SpaceReclaimCandidate) =>
    candidate.action !== null &&
    !busyIds.has(candidate.id) &&
    (!needsAck(candidate) || offerUnmanaged)
  return (
    <View>
      {disk ? <MobileReclaimDiskBar disk={disk} /> : null}
      <Text style={styles.intro}>
        {t(
          'workspaceSpace.reclaim.description',
          'Idle worktrees, folders Orca no longer tracks and caches. Work that is not committed and pushed is never offered.'
        )}
      </Text>
      {hasUnmanaged ? (
        <ListGroup style={styles.toggle}>
          <ListRow
            title={t('workspaceSpace.reclaim.offerUnmanaged', 'Offer folders Orca does not manage')}
            subtitle={t(
              'workspaceSpace.reclaim.offerUnmanagedHint',
              'Each still asks before it is deleted.'
            )}
            accessory={
              <MobileSwitch
                value={offerUnmanaged}
                onValueChange={setOfferUnmanaged}
                accessibilityLabel={t(
                  'workspaceSpace.reclaim.offerUnmanaged',
                  'Offer folders Orca does not manage'
                )}
              />
            }
          />
        </ListGroup>
      ) : null}
      {candidates.length === 0 ? (
        <Text style={styles.intro}>
          {t('workspaceSpace.reclaim.empty', 'Nothing to free up here right now.')}
        </Text>
      ) : null}
      {SPACE_RECLAIM_GROUP_ORDER.map((group) => {
        const rows = candidates.filter((candidate) => candidate.group === group)
        if (rows.length === 0) {
          return null
        }
        const total = rows.reduce((sum, candidate) => sum + (candidate.sizeBytes ?? 0), 0)
        return (
          <View key={group}>
            <SectionHeader title={`${spaceReclaimGroupTitle(group, t)} · ${formatBytes(total)}`} />
            <ListGroup>
              {rows.map((candidate) => {
                const can = pressable(candidate)
                const busy = busyIds.has(candidate.id)
                return (
                  <ListRow
                    key={candidate.id}
                    title={spaceReclaimCandidateName(candidate, t)}
                    subtitle={[
                      candidate.repoDisplayName,
                      candidate.branch,
                      spaceReclaimReasonText(candidate, t)
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                    subtitleLines={2}
                    value={
                      busy
                        ? t('workspaceSpace.reclaim.removing', 'Removing…')
                        : sizeText(candidate.sizeBytes)
                    }
                    valueColor={group === 'kept-work' ? colors.statusAmber : undefined}
                    subtitleNote={
                      can ? { text: actionLabel(candidate, t), color: colors.statusRed } : undefined
                    }
                    onPress={can ? () => setConfirming(candidate) : undefined}
                  />
                )
              })}
            </ListGroup>
          </View>
        )
      })}
      <ConfirmModal
        visible={confirming !== null}
        title={
          confirming
            ? confirming.action === 'clear-cache'
              ? t('workspaceSpace.reclaim.confirm.clearTitle', 'Clear {{name}}?', {
                  name: spaceReclaimCandidateName(confirming, t)
                })
              : t('workspaceSpace.reclaim.confirm.removeTitle', 'Remove {{name}}?', {
                  name: spaceReclaimCandidateName(confirming, t)
                })
            : ''
        }
        message={confirming ? confirmMessage(confirming, hostName, t) : undefined}
        confirmLabel={confirming ? actionLabel(confirming, t) : undefined}
        destructive
        onCancel={() => setConfirming(null)}
        onConfirm={() => {
          if (confirming) {
            onApply(confirming)
          }
          setConfirming(null)
        }}
      />
    </View>
  )
}

function confirmMessage(candidate: SpaceReclaimCandidate, hostName: string, t: Translate): string {
  const body =
    candidate.action === 'remove-worktree'
      ? t(
          'workspaceSpace.reclaim.confirm.worktreeBody',
          'Removes the checkout ({{size}}) on {{host}}: {{path}}. Its branch stays. {{reason}}.',
          {
            size: sizeText(candidate.sizeBytes),
            host: hostName,
            path: candidate.path,
            reason: spaceReclaimReasonText(candidate, t)
          }
        )
      : t(
          'workspaceSpace.reclaim.confirm.body',
          'This permanently deletes {{size}} on {{host}}: {{path}}. {{reason}}.',
          {
            size:
              candidate.sizeBytes === null
                ? t('workspaceSpace.reclaim.unknownSize', 'an unknown amount')
                : formatBytes(candidate.sizeBytes),
            host: hostName,
            path: candidate.path,
            reason: spaceReclaimReasonText(candidate, t)
          }
        )
  return needsAck(candidate)
    ? `${body}\n\n${t(
        'workspaceSpace.reclaim.confirm.unmanagedWarning',
        'Orca does not manage this folder. Delete it only if you checked it.'
      )}`
    : body
}

const stylesSheet = themedStyleSheet((colors) => ({
  intro: {
    color: colors.textSecondary,
    fontSize: 13,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md
  },
  toggle: { marginTop: spacing.md }
}))
