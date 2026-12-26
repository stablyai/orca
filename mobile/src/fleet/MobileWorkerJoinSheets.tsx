import {
  Boxes,
  Copy,
  Pencil,
  Link2,
  Server,
  LogOut,
  PauseCircle,
  PlayCircle,
  Terminal,
  Trash2,
  XCircle
} from 'lucide-react-native'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useClipboardWriter } from '../platform/clipboard/clipboard'
import type { FleetHost } from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import {
  JOIN_LINK_TTL_CHOICES_SECONDS,
  WORKER_JOIN_COMMAND,
  joinLinkIsActive,
  joinLinkStateLabel,
  joinLinkTtlLabel,
  joinLinkUsesLabel,
  joinablePoolDetailsText,
  maskWorkerJoinLink
} from '../../../src/shared/orchestration/fleet-dashboard/worker-join-display'
import type { MobileFleetActions } from './use-mobile-fleet-actions'
import type { MobileWorkerJoin } from './use-mobile-worker-join'
import type { WorkerJoinSheets } from './worker-join-sheet-state'
import { MobileJoinablePoolSheet } from './MobileJoinablePoolSheet'
import { MobilePoolInstallSheet } from './MobilePoolInstallSheet'

/** Whichever worker-join sheet is open: the link is shown masked and only copied on request. */
export function MobileWorkerJoinSheets({
  join,
  sheets,
  hosts,
  fleetActions,
  nowMs,
  showToast
}: {
  join: MobileWorkerJoin
  sheets: WorkerJoinSheets
  hosts: FleetHost[]
  fleetActions: MobileFleetActions
  nowMs: number
  showToast: (message: string) => void
}) {
  const t = useMobileTranslation()
  const clipboard = useClipboardWriter()
  const { sheet, open, close } = sheets
  const copy = (text: string, done: string) =>
    void clipboard.writeText(text).then(
      () => showToast(done),
      () => showToast(t('fleet.join.copyFailed', 'Could not reach the clipboard.'))
    )
  const worker = sheet?.kind === 'worker' ? sheet.worker : null
  const host = worker ? hosts.find((h) => h.environmentId === worker.environmentId) : undefined
  const result = sheet?.kind === 'linkResult' ? sheet.result : null
  const pool = sheet?.kind === 'pool' ? sheet.details : null
  const links = join.links ?? []
  return (
    <>
      <ActionSheetModal
        visible={sheet?.kind === 'register'}
        title={t('fleet.register.title', 'Register worker')}
        onClose={close}
        actions={[
          {
            label: t('fleet.register.machine', 'VM or machine…'),
            icon: Server,
            skipAutoClose: true,
            onPress: () => open({ kind: 'linkTtl' })
          },
          {
            label: t('fleet.register.kubernetes', 'Kubernetes pool…'),
            icon: Boxes,
            skipAutoClose: true,
            onPress: () => open({ kind: 'createPool' })
          }
        ]}
      />
      <ActionSheetModal
        visible={sheet?.kind === 'linkTtl'}
        title={t('fleet.join.dialog.title', 'Generate worker join link')}
        message={t('fleet.join.dialog.ttl', 'Valid for')}
        onClose={close}
        actions={JOIN_LINK_TTL_CHOICES_SECONDS.map((seconds) => ({
          label: joinLinkTtlLabel(t, seconds),
          icon: Link2,
          skipAutoClose: true,
          onPress: () =>
            void join
              .createLink(seconds)
              .then((created) =>
                created ? open({ kind: 'linkResult', result: created }) : close()
              )
        }))}
      />
      <ActionSheetModal
        visible={result !== null}
        title={t('fleet.join.result.title', 'Worker join link')}
        message={
          result
            ? `${maskWorkerJoinLink(result.link)}\n${joinLinkStateLabel(t, result.summary, nowMs)}\n${t(
                'fleet.join.result.description',
                'Shown only now. Copy it, then on the machine run the command below and paste the link.'
              )}`
            : undefined
        }
        onClose={close}
        actions={
          result
            ? [
                {
                  label: t('fleet.join.copy', 'Copy link'),
                  icon: Copy,
                  skipAutoClose: true,
                  onPress: () => copy(result.link, t('fleet.join.copied', 'Join link copied'))
                },
                {
                  label: t('fleet.join.copyCommand', 'Copy command'),
                  icon: Terminal,
                  hint: WORKER_JOIN_COMMAND,
                  skipAutoClose: true,
                  onPress: () =>
                    copy(WORKER_JOIN_COMMAND, t('fleet.join.commandCopied', 'Command copied'))
                }
              ]
            : []
        }
        cancelLabel={t('fleet.join.done', 'Done')}
      />
      <ActionSheetModal
        visible={sheet?.kind === 'links'}
        title={t('fleet.join.links.title', 'Join links ({{active}} active of {{n}})', {
          active: links.filter((link) => joinLinkIsActive(link, nowMs)).length,
          n: links.length
        })}
        onClose={close}
        actions={links.map((link) => ({
          label: link.label ?? link.pool ?? t('fleet.join.links.hostLink', 'machine link'),
          hint: `${joinLinkUsesLabel(t, link)} · ${joinLinkStateLabel(t, link, nowMs)}`,
          icon: XCircle,
          disabled: link.revokedAt !== null,
          status: link.revokedAt ? undefined : t('fleet.join.links.revoke', 'Revoke'),
          skipAutoClose: true,
          onPress: () => void join.revokeLink(link.id)
        }))}
      />
      <ActionSheetModal
        visible={worker !== null}
        title={worker?.name}
        onClose={close}
        actions={[
          ...(host && !host.drain
            ? [
                {
                  label: t('fleet.action.drain', 'Drain…'),
                  icon: PauseCircle,
                  closeBeforePress: true,
                  onPress: () => fleetActions.askDrain(host)
                }
              ]
            : []),
          ...(host?.drain
            ? [
                {
                  label: t('fleet.action.undrain', 'Undrain'),
                  icon: PlayCircle,
                  onPress: () => void fleetActions.undrain(host)
                }
              ]
            : []),
          ...(worker
            ? [
                {
                  label: t('fleet.join.remove', 'Remove…'),
                  icon: LogOut,
                  destructive: true,
                  skipAutoClose: true,
                  onPress: () => open({ kind: 'remove', worker })
                }
              ]
            : [])
        ]}
      />
      <ConfirmModal
        visible={sheet?.kind === 'remove'}
        title={t('fleet.join.removeDialog.title', 'Remove {{name}} from the fleet?', {
          name: sheet?.kind === 'remove' ? sheet.worker.name : ''
        })}
        message={t(
          'fleet.join.removeDialog.description',
          'It drains first: new work stops and running turns finish or move. Then it is unpaired and retired: it cannot join again with this installation. For a pool member, also scale the pool down in the cluster.'
        )}
        confirmLabel={t('fleet.join.removeDialog.confirm', 'Remove')}
        destructive
        onCancel={close}
        onConfirm={() => {
          if (sheet?.kind === 'remove') {
            void join.removeWorker(sheet.worker.environmentId).then(close)
          }
        }}
      />
      <ActionSheetModal
        visible={pool !== null}
        title={pool?.pool.name}
        message={pool ? joinablePoolDetailsText(pool) : undefined}
        onClose={close}
        actions={
          pool
            ? [
                {
                  label: t('fleet.join.card.installCommand', 'Install command'),
                  icon: Terminal,
                  navigates: true,
                  skipAutoClose: true,
                  onPress: () => open({ kind: 'installCommand', pool: pool.pool.name })
                },
                {
                  label: t('fleet.join.card.edit', 'Edit pool'),
                  icon: Pencil,
                  skipAutoClose: true,
                  onPress: () => open({ kind: 'editPool', pool: pool.pool })
                },
                ...(pool.needsHelmUpgrade?.length
                  ? [
                      {
                        label: t('fleet.join.card.copyUpgrade', 'Copy upgrade command'),
                        icon: Copy,
                        skipAutoClose: true,
                        onPress: () =>
                          void join.readUpgradeCommand(pool.pool.name).then((command) => {
                            if (command !== null) {
                              copy(
                                command,
                                t(
                                  'fleet.join.card.upgradeCopied',
                                  'Upgrade command copied. Run it where helm reaches the cluster; the badge clears once the manager runs the new values.'
                                )
                              )
                            }
                          })
                      }
                    ]
                  : []),
                {
                  label: t('fleet.join.card.copy', 'Copy details'),
                  icon: Copy,
                  skipAutoClose: true,
                  onPress: () =>
                    copy(
                      joinablePoolDetailsText(pool),
                      t('fleet.join.card.copied', 'Pool details copied')
                    )
                },
                {
                  label: t('fleet.join.deletePoolDialog.confirm', 'Delete pool'),
                  icon: Trash2,
                  destructive: true,
                  skipAutoClose: true,
                  onPress: () => open({ kind: 'deletePool', pool: pool.pool.name })
                }
              ]
            : []
        }
      />
      <MobilePoolInstallSheet
        pool={sheet?.kind === 'installCommand' ? sheet.pool : null}
        join={join}
        onClose={close}
        onCopy={copy}
      />
      <ConfirmModal
        visible={sheet?.kind === 'deletePool'}
        title={t('fleet.join.deletePoolDialog.title', 'Delete pool {{name}}?', {
          name: sheet?.kind === 'deletePool' ? sheet.pool : ''
        })}
        message={t(
          'fleet.join.deletePoolDialog.description',
          'Its join links stop working and its members drain and leave. Delete the deployment in the cluster as well.'
        )}
        confirmLabel={t('fleet.join.deletePoolDialog.confirm', 'Delete pool')}
        destructive
        onCancel={close}
        onConfirm={() => {
          if (sheet?.kind === 'deletePool') {
            void join.deletePool(sheet.pool).then(close)
          }
        }}
      />
      <MobileJoinablePoolSheet
        visible={sheet?.kind === 'createPool'}
        onClose={close}
        onCreate={join.createPool}
        image={join.image}
      />
      {sheet?.kind === 'editPool' ? (
        <MobileJoinablePoolSheet
          visible
          pool={sheet.pool}
          onClose={close}
          onCreate={join.updatePool}
          image={join.image}
        />
      ) : null}
    </>
  )
}
