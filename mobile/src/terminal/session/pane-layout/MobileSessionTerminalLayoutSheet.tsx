import { Columns2, LayoutGrid, Rows2, SquareTerminal } from 'lucide-react-native'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { ListRow } from '../../../ui/components/ListRow'
import { ListSection } from '../../../ui/components/ListSection'
import { Sheet } from '../../../ui/components/Sheet'
import { SheetHeader } from '../../../ui/components/sheet-header'
import { useWindowDimensions } from 'react-native'
import { windowFitsSideBySide } from './mobile-terminal-pane-layout'
import type { TerminalSplitLayout } from '../../../storage/preferences'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'

export function MobileSessionTerminalLayoutSheet({
  controller,
  visible,
  onClose
}: {
  controller: MobileSessionController
  visible: boolean
  onClose: () => void
}) {
  const t = useMobileTranslation()
  // Too narrow for columns (a phone held upright): one terminal or two stacked, as the split draws.
  const wide = windowFitsSideBySide(useWindowDimensions().width)
  const {
    canSplitTerminals,
    terminalSplitActive,
    toggleTerminalSplit,
    terminalSplitLayout,
    setTerminalSplitLayout
  } = controller
  const chooseSplitLayout = (layout: TerminalSplitLayout) => {
    setTerminalSplitLayout(layout)
    if (!terminalSplitActive) {
      toggleTerminalSplit()
    }
  }
  const splits = wide
    ? ([
        { layout: 'auto', label: t('session.terminalLayoutSheet.auto', 'Auto'), icon: LayoutGrid },
        {
          layout: 'side-by-side',
          label: t('session.terminalLayoutSheet.sideBySide', 'Side by side'),
          icon: Columns2
        },
        {
          layout: 'stacked',
          label: t('session.terminalLayoutSheet.stacked', 'Stacked'),
          icon: Rows2
        }
      ] as const)
    : ([
        {
          layout: 'stacked',
          label: t('session.terminalLayoutSheet.stacked', 'Stacked'),
          icon: Rows2
        }
      ] as const)
  // Paper's picker sheet: tap a row to pick and close; the current one has a brand check.
  const pick = (action: () => void) => {
    action()
    onClose()
  }
  const splitBlocked = !canSplitTerminals && !terminalSplitActive
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      header={
        <SheetHeader
          kind="picker"
          title={t('session.terminalLayoutSheet.title', 'Terminal layout')}
          onClose={onClose}
          closeLabel={t('common.close', 'Close')}
        />
      }
    >
      <ListSection variant="plain">
        <ListRow
          key="one"
          title={t('session.terminalLayoutSheet.oneTerminal', 'One terminal')}
          leading={{ kind: 'icon', icon: SquareTerminal }}
          selected={!terminalSplitActive}
          onPress={() =>
            pick(() => {
              if (terminalSplitActive) {
                toggleTerminalSplit()
              }
            })
          }
        />
        {splits.map(({ layout, label, icon }) => {
          // Narrow, every split draws as rows, so Stacked is the one that's on.
          const checked = terminalSplitActive && (!wide || terminalSplitLayout === layout)
          return (
            <ListRow
              key={layout}
              title={label}
              subtitle={
                splitBlocked
                  ? t(
                      'session.terminalLayoutSheet.needsSecondTerminal',
                      'Open a second terminal first'
                    )
                  : undefined
              }
              leading={{ kind: 'icon', icon }}
              selected={checked}
              disabled={splitBlocked}
              // Re-picking the checked row keeps the layout saved for a wider window.
              onPress={() =>
                pick(() => {
                  if (!checked) {
                    chooseSplitLayout(layout)
                  }
                })
              }
            />
          )
        })}
      </ListSection>
    </Sheet>
  )
}
