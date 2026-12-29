import { useBottomDrawerModalHostBackClaim } from '../../components/bottom-drawer/bottom-drawer-modal-host-scope'
import { HostKindIcon } from '../../components/icons/HostKindIcon'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { useDirectPairingInstallations } from '../../host-descriptors/direct-pairing-installations'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useKeyboardOcclusion } from '../../platform/keyboard/keyboard-occlusion'
import type { LauncherBoxModel } from './LauncherBox'
import { useLauncherFrame, type LauncherMachine } from './launcher-frame'

/** The one list of where to run: this computer, the hosts it reaches, and the other paired computers. */
export function LauncherMachineMenu({
  runTarget = null
}: {
  runTarget?: LauncherBoxModel['runTarget']
}) {
  const machine = useLauncherFrame()?.machine
  return machine ? <MachineMenu machine={machine} runTarget={runTarget} /> : null
}

function MachineMenu({
  machine,
  runTarget
}: {
  machine: LauncherMachine
  runTarget: LauncherBoxModel['runTarget']
}) {
  const t = useMobileTranslation()
  const installations = useDirectPairingInstallations()
  const keyboardInset = useKeyboardOcclusion()
  useBottomDrawerModalHostBackClaim(machine.open ? machine.onClose : null)
  const reached = runTarget?.choices ?? []
  const reachedAs = (hostId: string) => {
    const installationId = installations.get(hostId)?.installationId
    return installationId
      ? reached.find((choice) => choice.installationId === installationId)
      : undefined
  }
  const local = reached.find((choice) => choice.local)
  const remote = !!runTarget?.remote
  const pairedRow = ({
    id,
    here,
    label,
    detail,
    offline,
    onPick
  }: LauncherMachine['paired'][number]): ActionSheetAction => ({
    id: `paired:${id}`,
    label,
    status:
      [detail, offline && !here ? t('app.terminalSettings.offline', 'Offline') : '']
        .filter(Boolean)
        .join(' · ') || undefined,
    checked: here && !remote,
    disabled: offline && !here,
    renderIcon: () => <HostKindIcon hostId={undefined} size={17} />,
    onPress: () => {
      if (!here) {
        onPick()
      } else if (remote) {
        local?.onPick()
      }
    }
  })
  const reachedRow = (choice: (typeof reached)[number]): ActionSheetAction => ({
    id: choice.hostId,
    label: choice.label,
    checked: choice.checked,
    renderIcon: () => <HostKindIcon hostId={choice.hostId} size={17} />,
    onPress: () => {
      if (!choice.checked) {
        choice.onPick()
      }
    }
  })
  const groups = (): ActionSheetAction[][] => {
    const placed = new Set(reached.filter((choice) => choice.local))
    const rows = machine.paired.flatMap((paired) => {
      if (paired.here) {
        // The project may be only on hosts this computer reaches.
        return !remote || local ? [pairedRow(paired)] : []
      }
      // A machine this computer also reaches is one row in one place: the route in use, else its own pairing.
      const twin = reachedAs(paired.id)
      if (!twin) {
        return [pairedRow(paired)]
      }
      if (placed.has(twin)) {
        return []
      }
      placed.add(twin)
      return [twin.checked || paired.offline ? reachedRow(twin) : pairedRow(paired)]
    })
    return [[...rows, ...reached.filter((choice) => !placed.has(choice)).map(reachedRow)]]
  }
  return (
    <PullDownMenu
      visible={machine.open}
      anchorRef={machine.anchorRef}
      align="start"
      groups={groups}
      stacked
      keyboardInset={keyboardInset}
      onClose={machine.onClose}
    />
  )
}
