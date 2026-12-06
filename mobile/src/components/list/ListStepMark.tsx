import { Text } from '../../ui/components/Text'
import { CheckGlyph } from '../../ui/glyphs'
import { Icon } from '../../ui/icon'
import { cn, View } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { TABULAR_NUMS } from './ListRow'

/** A numbered step as a ListRow's leading mark (fills its 20 slot); ticked once the step is done. */
export function ListStepMark({ n, done }: { n: number; done: boolean }) {
  const colors = useUiColors()
  return (
    <View
      className={cn(
        'size-5 items-center justify-center rounded-full',
        done ? 'bg-primary' : 'bg-fill'
      )}
    >
      {done ? (
        <Icon icon={CheckGlyph} size={16} color={colors.primaryForeground} />
      ) : (
        <Text variant="caption" weight="medium" tone="muted" style={TABULAR_NUMS}>
          {n}
        </Text>
      )}
    </View>
  )
}
