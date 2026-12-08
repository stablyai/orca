import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { Text } from '../../ui/components/Text'
import { MotionSurface, Pressable, View } from '../../ui/primitives'
import { pressFillStyle } from '../../ui/press'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import type { MobileNewTabAgentOption } from './mobile-new-tab-agent-options'

const AGENT_GRID_COLUMNS = 3

/** The agents a sheet can start, as tiles three to a row. */
export function MobileAgentTileGrid({
  options,
  showCliOnly,
  onPick
}: {
  options: readonly MobileNewTabAgentOption[]
  /** Notes tiles whose agent the host can only start as a CLI. */
  showCliOnly: boolean
  onPick: (option: MobileNewTabAgentOption) => void
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  // Short last rows keep empty slots so every tile stays a third of the row wide.
  const rows: { options: MobileNewTabAgentOption[]; emptySlots: string[] }[] = []
  for (let start = 0; start < options.length; start += AGENT_GRID_COLUMNS) {
    const rowOptions = options.slice(start, start + AGENT_GRID_COLUMNS)
    const emptySlots: string[] = []
    for (let column = rowOptions.length; column < AGENT_GRID_COLUMNS; column += 1) {
      emptySlots.push(`empty:${column}`)
    }
    rows.push({ options: rowOptions, emptySlots })
  }
  return (
    <View className="gap-2">
      {rows.map((row) => (
        <View key={row.options.map((option) => option.agent).join(':')} className="flex-row gap-2">
          {row.options.map((option) => (
            <Pressable
              key={option.agent}
              onPress={() => onPick(option)}
              accessibilityRole="button"
              accessibilityLabel={option.label}
              className="min-w-0 flex-1"
            >
              {({ pressed }) => (
                // A grouped section's card, pressed like a row.
                <MotionSurface
                  className="h-20 items-center justify-center gap-2 overflow-hidden rounded-lg px-2"
                  style={pressFillStyle(pressed, colors.fillPressed, colors.card)}
                >
                  <MobileAgentIcon agentId={option.agent} size={24} />
                  <Text
                    variant="footnote"
                    weight="semibold"
                    numberOfLines={1}
                    className="max-w-full"
                  >
                    {option.label}
                  </Text>
                  {showCliOnly && option.cliOnly ? (
                    // Sits in the tile's gap, so a noted tile keeps the others' height.
                    <Text
                      variant="caption"
                      tone="muted"
                      numberOfLines={1}
                      className="-mt-1 max-w-full"
                    >
                      {t('session.sheets.cliOnly', 'CLI only')}
                    </Text>
                  ) : null}
                </MotionSurface>
              )}
            </Pressable>
          ))}
          {row.emptySlots.map((slot) => (
            // Padded like a tile: flex shares space after padding, so a bare spacer would widen its row's tiles.
            <View key={slot} className="flex-1 px-2" />
          ))}
        </View>
      ))}
    </View>
  )
}
