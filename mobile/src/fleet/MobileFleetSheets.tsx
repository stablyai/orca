import {
  ArrowRightLeft,
  Cpu,
  Gauge,
  HardDrive,
  LogOut,
  MemoryStick,
  PauseCircle,
  PlayCircle,
  ShieldCheck,
  ArrowUpRight,
  Users,
  UserMinus,
  UserPlus,
  X
} from 'lucide-react-native'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { PickerModal } from '../components/sheets/PickerModal'
import { TextInputModal } from '../components/sheets/TextInputModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { formatMib } from '../../../src/shared/orchestration/hosts/host-resources-contract'
import type {
  FleetHost,
  FleetHostWorker
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { fleetTrustChoice } from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import { workerMoveTargetDetail } from '../../../src/shared/orchestration/fleet-dashboard/worker-move-targets'
import type { BudgetField, MobileFleetActions } from './use-mobile-fleet-actions'
import type { FleetUsageHost } from './use-mobile-fleet-host-memory'
import type { FleetReclaimHost } from './use-mobile-fleet-reclaim'
import { fleetHostLowDisk } from './MobileFleetLowDisk'
import { removeHostActions } from './MobileRemoveHostSheet'
import { continueOnActions } from './mobile-fleet-continue-on'

const MIB_PER_GIB = 1024

/** "" clears a limit (null); otherwise a non-negative number, or undefined when unreadable. */
function readLimit(text: string, scale = 1): number | null | undefined {
  if (text.trim() === '') {
    return null
  }
  const value = Number(text.replace(',', '.'))
  return Number.isFinite(value) && value >= 0 ? value * scale : undefined
}

/** Whichever fleet sheet is open; every destructive step is confirmed first. */
export function MobileFleetSheets({
  actions,
  hosts,
  onOpenWorker,
  onOpenUsage,
  onOpenReclaim
}: {
  actions: MobileFleetActions
  hosts: FleetHost[]
  onOpenWorker: (host: FleetHost, worker: FleetHostWorker) => void
  /** Opens a host's usage by workspace; null when the coordinator cannot report it. */
  onOpenUsage: ((host: FleetUsageHost) => void) | null
  /** Opens Free up space on a host; null when the coordinator cannot relay it. */
  onOpenReclaim: ((host: FleetReclaimHost) => void) | null
}) {
  const t = useMobileTranslation()
  const { sheet, close, setSheet } = actions
  const self = t('fleet.coordinator.self', 'this coordinator')
  const nameOf = (id: string | null) =>
    id === null || id === 'here' || id === 'local'
      ? self
      : (hosts.find((h) => h.environmentId === id)?.name ?? id)
  const budgetLabel = (field: BudgetField) =>
    field === 'workerRamMib'
      ? t('fleet.budgetDialog.ram', 'Worker RAM (GiB)')
      : field === 'workerCpu'
        ? t('fleet.budgetDialog.cpu', 'Worker CPUs')
        : t('fleet.workerLimit.label', 'Limit workers')
  const hostSheet = sheet?.kind === 'host' ? sheet.host : null
  const away = hostSheet
    ? hostSheet.lease?.awayExpected === true || hostSheet.leaseState === 'away'
    : false
  const targets =
    sheet?.kind === 'move'
      ? hosts.filter(
          (h) =>
            h.environmentId !== sheet.host.environmentId &&
            !h.drain &&
            (h.fleetRole === undefined || h.fleetRole === 'worker') &&
            (h.leaseState === null || h.leaseState === 'live')
        )
      : []
  return (
    <>
      <ActionSheetModal
        visible={hostSheet !== null}
        title={hostSheet?.name}
        onClose={close}
        actions={
          hostSheet
            ? [
                ...(onOpenUsage
                  ? [
                      {
                        label: t('fleet.action.usage', 'Usage by workspace'),
                        icon: Gauge,
                        closeBeforePress: true,
                        onPress: () =>
                          onOpenUsage({ id: hostSheet.environmentId, name: hostSheet.name })
                      }
                    ]
                  : []),
                ...(onOpenReclaim
                  ? [
                      {
                        label: t('fleet.action.freeUpSpace', 'Free up space…'),
                        icon: HardDrive,
                        ...(fleetHostLowDisk(hostSheet)
                          ? { status: t('fleet.host.lowDisk', 'Low disk') }
                          : {}),
                        closeBeforePress: true,
                        onPress: () =>
                          onOpenReclaim({ id: hostSheet.environmentId, name: hostSheet.name })
                      }
                    ]
                  : []),
                {
                  label: away
                    ? t('fleet.action.markBack', 'Mark back')
                    : t('fleet.action.markAway', 'Mark away'),
                  icon: away ? PlayCircle : PauseCircle,
                  onPress: () => void actions.setAway(hostSheet, !away)
                },
                hostSheet.drain
                  ? {
                      label: t('fleet.action.undrain', 'Undrain'),
                      icon: PlayCircle,
                      onPress: () => void actions.undrain(hostSheet)
                    }
                  : {
                      label: t('fleet.action.drain', 'Drain…'),
                      icon: LogOut,
                      closeBeforePress: true,
                      onPress: () => actions.askDrain(hostSheet)
                    },
                {
                  label: t('fleet.action.budget', 'Worker budget…'),
                  icon: MemoryStick,
                  closeBeforePress: true,
                  onPress: () => setSheet({ kind: 'budget', host: hostSheet })
                },
                {
                  label: t('fleet.action.trust', 'Trust…'),
                  icon: ShieldCheck,
                  status: fleetTrustChoice(t, hostSheet.trust).label,
                  closeBeforePress: true,
                  onPress: () => setSheet({ kind: 'trust', host: hostSheet })
                },
                ...roleActions(t, hostSheet, setSheet),
                ...removeHostActions(t, hostSheet, setSheet)
              ]
            : []
        }
      />
      <ActionSheetModal
        visible={sheet?.kind === 'budget'}
        title={
          sheet?.kind === 'budget'
            ? t('fleet.budgetDialog.title', 'Worker budget on {{name}}', { name: sheet.host.name })
            : undefined
        }
        onClose={close}
        actions={
          sheet?.kind === 'budget'
            ? (['workerRamMib', 'workerCpu', 'maxWorkers'] as const).map((field) => ({
                label: budgetLabel(field),
                icon: field === 'workerRamMib' ? MemoryStick : field === 'workerCpu' ? Cpu : Users,
                status:
                  budgetValue(sheet.host, field) ??
                  (field === 'maxWorkers'
                    ? t('fleet.workerLimit.none', 'No limit')
                    : t('fleet.dialog.emptyNoLimit', 'Empty: no limit')),
                closeBeforePress: true,
                onPress: () => setSheet({ kind: 'budgetField', host: sheet.host, field })
              }))
            : []
        }
      />
      <TextInputModal
        visible={sheet?.kind === 'budgetField'}
        title={sheet?.kind === 'budgetField' ? budgetLabel(sheet.field) : ''}
        message={t('fleet.dialog.emptyNoLimit', 'Empty: no limit')}
        keyboardType="decimal-pad"
        allowEmpty
        defaultValue={sheet?.kind === 'budgetField' ? budgetInput(sheet.host, sheet.field) : ''}
        submitLabel={t('fleet.dialog.save', 'Save')}
        onCancel={close}
        onSubmit={(text) => {
          if (sheet?.kind !== 'budgetField') {
            return
          }
          const value = readLimit(text, sheet.field === 'workerRamMib' ? MIB_PER_GIB : 1)
          if (value !== undefined) {
            void actions.setBudget(sheet.host, sheet.field, value)
          }
          close()
        }}
      />
      <ConfirmModal
        visible={sheet?.kind === 'drain'}
        title={
          sheet?.kind === 'drain'
            ? t('fleet.drainDialog.title', 'Drain {{name}}?', { name: sheet.host.name })
            : ''
        }
        message={
          sheet?.kind === 'drain'
            ? [
                t(
                  'fleet.drainDialog.description',
                  'No new work goes there. Each worker moves at the end of its current turn; command jobs finish on their own. Undrain to stop.'
                ),
                sheet.plan === null
                  ? t('fleet.drainDialog.planning', 'Reading the plan…')
                  : sheet.plan.plan.length === 0 && sheet.plan.jobs.length === 0
                    ? t('fleet.drainDialog.empty', 'Nothing runs there now.')
                    : [
                        ...sheet.plan.plan.map(
                          (item) =>
                            `${item.title ?? t('bots.chats.untitledWorker', 'Worker')} → ${item.to ? nameOf(item.to) : (item.why ?? '')}`
                        ),
                        ...sheet.plan.jobs.map(
                          (job) =>
                            `${job.command} · ${t('fleet.drainDialog.jobWaits', 'waits for it to end')}`
                        )
                      ].join('\n')
              ].join('\n\n')
            : undefined
        }
        confirmLabel={t('fleet.drainDialog.confirm', 'Drain')}
        destructive
        onCancel={close}
        onConfirm={() => {
          if (sheet?.kind === 'drain' && sheet.plan !== null) {
            void actions.drain(sheet.host)
          }
          close()
        }}
      />
      <ActionSheetModal
        visible={sheet?.kind === 'worker'}
        title={
          sheet?.kind === 'worker'
            ? (sheet.worker.title ?? t('bots.chats.untitledWorker', 'Worker'))
            : undefined
        }
        onClose={close}
        actions={
          sheet?.kind === 'worker'
            ? [
                {
                  label: t('fleet.action.open', 'Open'),
                  icon: ArrowUpRight,
                  closeBeforePress: true,
                  onPress: () => onOpenWorker(sheet.host, sheet.worker)
                },
                {
                  label: t('fleet.action.move', 'Move…'),
                  icon: ArrowRightLeft,
                  closeBeforePress: true,
                  onPress: () => setSheet({ kind: 'move', host: sheet.host, worker: sheet.worker })
                },
                ...continueOnActions(t, sheet.worker, actions),
                ...(sheet.worker.queuedMove && !sheet.worker.queuedMove.startedAt
                  ? [
                      {
                        label: t('fleet.queuedMove.cancel', 'Cancel move'),
                        icon: X,
                        closeBeforePress: true,
                        onPress: () => void actions.cancelMove(sheet.worker)
                      }
                    ]
                  : [])
              ]
            : []
        }
      />
      <PickerModal
        visible={sheet?.kind === 'move'}
        title={t('fleet.moveDialog.target', 'Target host')}
        subtitle={t(
          'fleet.moveDialog.queuedDescription',
          'It moves now if it is resting. If it is in a turn, the move is queued and runs when that turn ends; it continues there from that turn.'
        )}
        options={targets.map((h) => ({
          value: h.environmentId,
          label: nameOf(h.environmentId),
          subtitle:
            workerMoveTargetDetail(
              t,
              { trust: h.trust, ramLeftMib: h.room?.ramLeftMib ?? null },
              (tier) => fleetTrustChoice(t, tier).label
            ) ?? undefined
        }))}
        selected=""
        onClose={close}
        onSelect={(to) => {
          if (sheet?.kind === 'move') {
            void actions.move(sheet.worker, to)
          }
          close()
        }}
      />
      <ConfirmModal
        visible={sheet?.kind === 'suspend'}
        title={
          sheet?.kind === 'suspend'
            ? t('fleet.suspendDialog.title', 'Suspend idle members of {{name}}?', {
                name: sheet.pool.pool.name
              })
            : ''
        }
        message={t(
          'fleet.suspendDialog.description',
          'Members with no work stop now and keep their volumes; the pool resumes them when work needs room.'
        )}
        confirmLabel={t('fleet.suspendDialog.confirm', 'Suspend')}
        destructive
        onCancel={close}
        onConfirm={() => {
          if (sheet?.kind === 'suspend') {
            void actions.suspendIdle(sheet.pool)
          }
          close()
        }}
      />
      <TextInputModal
        visible={sheet?.kind === 'project'}
        title={t('fleet.projectDialog.max', 'Workers at once')}
        message={t('fleet.dialog.emptyRemoves', 'Empty: remove the limit')}
        keyboardType="number-pad"
        allowEmpty
        defaultValue={sheet?.kind === 'project' ? String(sheet.project.maxWorkers) : ''}
        submitLabel={t('fleet.dialog.save', 'Save')}
        onCancel={close}
        onSubmit={(text) => {
          const value = readLimit(text)
          if (sheet?.kind === 'project' && value !== undefined) {
            void actions.setProjectLimit(sheet.project, value === null ? null : Math.round(value))
          }
          close()
        }}
      />
    </>
  )
}

/** Use as fleet worker for a remote host; stop for one the owner made a worker; keep for one leaving. */
function roleActions(
  t: ReturnType<typeof useMobileTranslation>,
  host: FleetHost,
  setSheet: MobileFleetActions['setSheet']
) {
  if (host.fleetRole === 'remote' || host.fleetRole === 'stopping') {
    return [
      {
        label:
          host.fleetRole === 'remote'
            ? t('fleet.role.use', 'Use as fleet worker…')
            : t('fleet.role.keep', 'Keep as fleet worker…'),
        icon: UserPlus,
        closeBeforePress: true,
        onPress: () => setSheet({ kind: 'useAsWorker', host })
      }
    ]
  }
  return host.fleetRole === 'worker' && host.workerVia === 'owner'
    ? [
        {
          label: t('fleet.role.stop', 'Stop using as worker…'),
          icon: UserMinus,
          closeBeforePress: true,
          onPress: () => setSheet({ kind: 'stopWorker', host })
        }
      ]
    : []
}

function budgetValue(host: FleetHost, field: BudgetField): string | null {
  const policy = host.room?.policy
  switch (field) {
    case 'workerRamMib':
      return policy?.workerRamMib == null ? null : formatMib(policy.workerRamMib)
    case 'workerCpu':
      return policy?.workerCpu == null ? null : String(policy.workerCpu)
    case 'maxWorkers':
      return host.maxWorkers === null ? null : String(host.maxWorkers)
  }
}

function budgetInput(host: FleetHost, field: BudgetField): string {
  const policy = host.room?.policy
  switch (field) {
    case 'workerRamMib':
      return policy?.workerRamMib == null
        ? ''
        : String(Math.round((policy.workerRamMib / MIB_PER_GIB) * 10) / 10)
    case 'workerCpu':
      return policy?.workerCpu == null ? '' : String(policy.workerCpu)
    case 'maxWorkers':
      return host.maxWorkers === null ? '' : String(host.maxWorkers)
  }
}
