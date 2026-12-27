import { Children, createContext, useContext, type ReactNode } from 'react'
import { useWindowDimensions, View } from 'react-native'
import { radius, screenMargin, space } from '../theme/tokens'
import { uiStyleSheet, useUiStyles } from '../theme/ui-theme'
import { Text } from './Text'

export type ListPlacement = {
  readonly grouped: boolean
  // A hairline under the row, inset to where its text starts; every row but the last.
  readonly separated: boolean
}

const PLACEMENTS = {
  plain: { grouped: false, separated: false },
  plainSeparated: { grouped: false, separated: true },
  grouped: { grouped: true, separated: false },
  groupedSeparated: { grouped: true, separated: true }
} as const satisfies Record<string, ListPlacement>

const ListPlacementContext = createContext<ListPlacement>(PLACEMENTS.plain)

export function useListPlacement(): ListPlacement {
  return useContext(ListPlacementContext)
}

const sheet = uiStyleSheet(({ colors }) => ({
  header: { paddingBottom: space[2] },
  footer: { paddingTop: space[2] },
  groupedLabel: { paddingHorizontal: space[4] },
  // Clips the pressed highlight to the card's corners.
  card: { backgroundColor: colors.card, borderRadius: radius.lg, overflow: 'hidden' }
}))

export type ListSectionProps = {
  // Plain rows sit on the screen; inset grouped rows sit in a card on backgroundGrouped.
  variant: 'plain' | 'insetGrouped'
  // Title case, e.g. "Notifications".
  header?: string
  footer?: string
  // ListRows as direct children, not in Fragments: each gets its separator from its position here.
  children: ReactNode
}

/** A run of ListRows under an optional header. Takes the full screen width; stack sections 24 apart (space[6]). */
export function ListSection({
  variant,
  header,
  footer,
  children
}: ListSectionProps): React.JSX.Element {
  const s = useUiStyles(sheet)
  const margin = screenMargin(useWindowDimensions().width)
  const grouped = variant === 'insetGrouped'
  const rows = Children.toArray(children)
  // Grouped labels line up with the row text inside the card; plain ones with the screen margin.
  const label = grouped ? s.groupedLabel : { paddingHorizontal: margin }
  return (
    <View style={grouped ? { marginHorizontal: margin } : null}>
      {header ? (
        <View style={[s.header, label]}>
          <Text variant="footnote" tone="mutedForeground" role="heading">
            {header}
          </Text>
        </View>
      ) : null}
      <View style={grouped ? s.card : null}>
        {rows.map((row, index) => {
          const separated = index < rows.length - 1
          const placement = grouped
            ? separated
              ? PLACEMENTS.groupedSeparated
              : PLACEMENTS.grouped
            : separated
              ? PLACEMENTS.plainSeparated
              : PLACEMENTS.plain
          return (
            // Children.toArray gives each row a stable key.
            <ListPlacementContext.Provider key={keyOf(row, index)} value={placement}>
              {row}
            </ListPlacementContext.Provider>
          )
        })}
      </View>
      {footer ? (
        <View style={[s.footer, label]}>
          <Text variant="footnote" tone="mutedForeground">
            {footer}
          </Text>
        </View>
      ) : null}
    </View>
  )
}

function keyOf(child: ReturnType<typeof Children.toArray>[number], index: number) {
  return typeof child === 'object' && 'key' in child && child.key !== null ? child.key : index
}
