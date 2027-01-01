import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
  type RefObject
} from 'react'
import { StyleSheet, View } from 'react-native'
import { ListChecks } from 'lucide-react-native'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { FoldListButton } from '../components/nav-bar/FoldListButton'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useRouteShown } from '../navigation/route-shown'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { ListFoldContext, TakeRoomContext } from './list-fold'
import { OutsideNavRail, OutsideNavRailContext } from './nav-rail-scope'
import { BesideOwnListContext, PaneHingeContext, PaneWidthContext } from './pane-size'

const LIST_WIDTH = 320

/** The picked row's own key, for the row to light itself; null while the list has the screen to itself. */
export const PickedRowContext = createContext<string | null>(null)

/**
 * A screen's list beside what is picked in it, on an opened iPhone Duo: while the screen shows, Home's
 * list folds away and leaves it the whole width.
 */
export function useListBeside(allowed = true) {
  const takeRoom = useContext(TakeRoomContext)
  const width = useContext(PaneWidthContext)
  const shown = useRouteShown()
  const takes = allowed && shown ? takeRoom : null
  useLayoutEffect(() => {
    takes?.(true)
    return () => takes?.(false)
  }, [takes])
  const [folded, setFolded] = useState(false)
  const roomy = allowed && takeRoom !== null && width !== null && width >= 2 * LIST_WIDTH
  const beside = roomy && !folded
  return useMemo(
    () => ({
      beside,
      /** Folds this list away; Back on the picked one brings it back. */
      foldList: () => setFolded(true),
      showList: roomy && folded ? () => setFolded(false) : null
    }),
    [beside, folded, roomy]
  )
}
export type OwnListBeside = ReturnType<typeof useListBeside>

/** Where the page beside such a list starts. Half folded like a book, both keep clear of the hinge. */
export function useBesideStart() {
  const width = useContext(PaneWidthContext)
  const hinge = useContext(PaneHingeContext)
  return hinge && width !== null
    ? { start: width - hinge.past, gap: hinge.gap }
    : { start: LIST_WIDTH, gap: 0 }
}

/** Such a screen's list, with `empty` where the picked one stands. Alone, it is just its children. */
export function OwnList(props: {
  list: OwnListBeside
  picked: string | null
  empty: ReactNode
  children: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  const width = useContext(PaneWidthContext)
  const outside = useContext(OutsideNavRailContext)
  const { start, gap } = useBesideStart()
  const { picked } = props
  const { beside, foldList } = props.list
  const fold = useMemo(
    () => (beside && picked !== null ? { folded: false, toggle: foldList } : null),
    [beside, foldList, picked]
  )
  return (
    <View style={styles.row}>
      <View style={beside ? [{ width: start - gap }, !gap && styles.divided] : staticStyles.fill}>
        <PaneWidthContext value={beside ? start - gap : width}>
          <OutsideNavRail when={beside || outside}>
            <PickedRowContext value={beside ? picked : null}>
              <ListFoldContext value={fold}>{props.children}</ListFoldContext>
            </PickedRowContext>
          </OutsideNavRail>
        </PaneWidthContext>
      </View>
      {beside ? <View style={[staticStyles.fill, { marginLeft: gap }]}>{props.empty}</View> : null}
    </View>
  )
}

/** Folds such a list away, from its own bar; none without a page to give the room to. */
export const foldListButton = ({ beside, foldList }: OwnListBeside, pageOpen: boolean): ReactNode =>
  beside && pageOpen ? <FoldListButton fold={{ folded: false, toggle: foldList }} /> : undefined

/** Beside a list with nothing to show from it, which an empty list says for itself. */
export function NothingPicked({ hasRows }: { hasRows: boolean }) {
  const t = useMobileTranslation()
  return (
    <MobileStateView
      icon={ListChecks}
      title={t('home.beside.nothingOpen', 'Nothing open')}
      message={
        hasRows
          ? t('home.beside.pickFromList', 'Pick something from the list to open it here.')
          : undefined
      }
    />
  )
}

/** The picked one, in the rest of the screen's width while the list stands beside it. */
export function PickedInList(props: {
  list?: OwnListBeside
  onTouch?: () => void
  children: ReactNode
}) {
  const width = useContext(PaneWidthContext)
  const hinge = useContext(PaneHingeContext)
  const { start } = useBesideStart()
  const beside = props.list?.beside === true && width !== null
  return (
    <PaneWidthContext value={beside ? width - start : width}>
      <PaneHingeContext value={beside ? null : hinge}>
        <BesideOwnListContext value={beside}>
          <View
            style={staticStyles.fill}
            onTouchStart={props.onTouch}
            onKeyDownCapture={props.onTouch}
          >
            {props.children}
          </View>
        </BesideOwnListContext>
      </PaneHingeContext>
    </PaneWidthContext>
  )
}

/** What a list's first row shows by itself, until someone picks or touches it. */
export type Unasked = { key: string; of: string } | null

/**
 * Shows a list's first one where nothing is picked. Nobody asked for it, so until it is touched it goes
 * again with the room beside the list, or with the list it was first in. Picking a row clears `unasked`.
 */
export function useFirstBeside(
  { beside, showList }: OwnListBeside,
  options: {
    unasked: RefObject<Unasked>
    picked: string | null
    first: string | null
    /** Which list `first` is in, where a screen has several. */
    of?: string
    show: () => void
    drop: () => void
  }
): () => void {
  const { unasked, picked, first, of = '', show, drop } = options
  const touch = useCallback(() => {
    unasked.current = null
  }, [unasked])
  useLayoutEffect(() => {
    const last = unasked.current
    // Folding the list away gives the open one the room, so someone reads it.
    if (last === null || last.key !== picked || showList) {
      touch()
    } else if (!beside || last.of !== of) {
      touch()
      drop()
    }
  }, [beside, drop, of, picked, showList, touch, unasked])
  useEffect(() => {
    if (picked === null && showList) {
      showList()
    } else if (picked === null && beside && first !== null) {
      show()
      unasked.current = { key: first, of }
    }
  }, [beside, first, of, picked, show, showList, unasked])
  return touch
}

const staticStyles = StyleSheet.create({ fill: { flex: 1, minWidth: 0 } })

const stylesSheet = themedStyleSheet((colors) => ({
  row: { flex: 1, flexDirection: 'row' },
  divided: { borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: colors.separator }
}))
