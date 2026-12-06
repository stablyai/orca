import { Fragment } from 'react'
import { StyleSheet } from 'react-native'
import { Text } from '../../ui/components/Text'
import { View } from '../../ui/primitives'
import { TABULAR_NUMS } from './ListRow'
export type NumberedStep = { readonly id: string; readonly title: string; readonly desc: string }

// Row inset 16 + 24 number + 12 gap: the hairline starts where the text does.
const SEPARATOR_INSET = 52

/** A panel of numbered steps with hairlines between them, as on Home's pairing guide. */
export function NumberedStepsPanel(props: { steps: readonly NumberedStep[] }) {
  return (
    <View className="overflow-hidden rounded-lg bg-card">
      {props.steps.map((step, index) => (
        <Fragment key={step.id}>
          {index > 0 ? (
            <View
              className="bg-separator"
              style={{ marginLeft: SEPARATOR_INSET, height: StyleSheet.hairlineWidth }}
            />
          ) : null}
          <View className="flex-row items-start gap-3 px-4 py-3">
            <View className="size-6 items-center justify-center rounded-full bg-fill">
              <Text variant="footnote" weight="semibold" style={TABULAR_NUMS}>
                {index + 1}
              </Text>
            </View>
            <View className="min-w-0 flex-1">
              <Text variant="body">{step.title}</Text>
              <Text variant="subhead" tone="muted">
                {step.desc}
              </Text>
            </View>
          </View>
        </Fragment>
      ))}
    </View>
  )
}
