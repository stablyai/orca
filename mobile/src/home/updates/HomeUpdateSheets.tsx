import { useCallback, useState } from 'react'
import { Text } from 'react-native'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { ListGroup, ListRow } from '../../components/list/ListGroup'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { HostOrcaUpdateSheet } from '../../host-screen/identity/updates/HostOrcaUpdateSheet'
import { hostOrcaUpdateRowValue } from '../../host-screen/identity/updates/host-orca-update-row-value'
import {
  hostOrcaUpdateSheetActions,
  openHostOrcaUpdate
} from '../../host-screen/identity/updates/host-orca-update-run'
import {
  useHostOrcaUpdate,
  useHostOrcaUpdateWaiting
} from '../../host-screen/identity/updates/use-host-orca-update'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useRpcClientContext } from '../../transport/connection/client-context'
import { hasHomeComputerUpdate } from './use-home-computer-updates'

type UpdatingComputer = { id: string; name: string }

/** Update's sheet over the Feed: one computer's, or every one Update all started. */
export function useHomeUpdateSheets(isOnline: (hostId: string) => boolean) {
  const connections = useRpcClientContext()
  // Kept while closing, so the sheet doesn't empty on its way down.
  const [one, setOne] = useState<UpdatingComputer | null>(null)
  const [oneOpen, setOneOpen] = useState(false)
  const [all, setAll] = useState<readonly UpdatingComputer[]>([])
  const [allOpen, setAllOpen] = useState(false)
  const update = useHostOrcaUpdate(one?.id ?? '')
  const waiting = useHostOrcaUpdateWaiting(one?.id ?? '')
  const openOne = useCallback(
    (computer: UpdatingComputer): void => {
      setAllOpen(false)
      setOne(computer)
      setOneOpen(true)
      openHostOrcaUpdate(connections, computer.id, computer.name)
    },
    [connections]
  )
  return {
    openOne,
    openAll: (computers: readonly UpdatingComputer[]): void => {
      setAll(computers)
      setAllOpen(true)
      for (const { id, name } of computers) {
        openHostOrcaUpdate(connections, id, name)
      }
    },
    isOpenFor: (hostId: string): boolean =>
      (oneOpen && one?.id === hostId) || (allOpen && all.some(({ id }) => id === hostId)),
    sheets: (
      <>
        <HostOrcaUpdateSheet
          visible={oneOpen}
          hostId={one?.id}
          hostName={one?.name ?? ''}
          update={update}
          waiting={waiting}
          online={one !== null && isOnline(one.id)}
          onClose={() => setOneOpen(false)}
          {...hostOrcaUpdateSheetActions(connections, one?.id ?? '', one?.name ?? '')}
        />
        <UpdateAllSheet
          visible={allOpen}
          computers={all}
          onClose={() => setAllOpen(false)}
          onOpen={openOne}
        />
      </>
    )
  }
}

function UpdateAllSheet(props: {
  visible: boolean
  computers: readonly UpdatingComputer[]
  onClose: () => void
  onOpen: (computer: UpdatingComputer) => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  return (
    <BottomDrawer visible={props.visible} onClose={props.onClose}>
      <SheetHeader
        title={t('host.updates.updateOrca', 'Update Orca')}
        leading={{ label: t('host.updates.hide', 'Hide'), symbol: 'close', onPress: props.onClose }}
      />
      <ListGroup>
        {props.computers.map((computer) => (
          <UpdateAllRow key={computer.id} computer={computer} onOpen={props.onOpen} />
        ))}
      </ListGroup>
      <Text style={styles.note}>
        {t(
          'home.computers.updateAllNote',
          'Each computer is away for a moment while it restarts. You’re asked first if that would stop a chat or terminal.'
        )}
      </Text>
    </BottomDrawer>
  )
}

function UpdateAllRow(props: {
  computer: UpdatingComputer
  onOpen: (computer: UpdatingComputer) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const update = useHostOrcaUpdate(props.computer.id)
  const waiting = useHostOrcaUpdateWaiting(props.computer.id)
  // A computer removed meanwhile has nothing left to say.
  if (!update.snapshot && !update.entry && !update.busy) {
    return null
  }
  // Settled updates are forgotten once their row on the Feed has said so.
  const done = !update.busy && (update.entry?.phase === 'updated' || !hasHomeComputerUpdate(update))
  const words = done
    ? { value: t('host.updates.updated', 'Updated'), valueColor: colors.textSecondary }
    : hostOrcaUpdateRowValue(update, t, colors, waiting)
  return (
    <ListRow
      title={props.computer.name}
      {...words}
      onPress={done ? undefined : () => props.onOpen(props.computer)}
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  note: {
    marginTop: spacing.md,
    paddingHorizontal: spacing.lg,
    ...type.footnote,
    color: colors.textSecondary
  }
}))
