import { Children, isValidElement, type ReactNode } from 'react'
import { ListRow, ListRowSeparatorContext } from '../../ui/components/ListRow'
import { ListSection, type ListSectionProps } from '../../ui/components/ListSection'
import { cn, View } from '../../ui/primitives'
import type { WorkspaceViewChoice } from '../../../../src/shared/workspace-view/workspace-view-options'

export function CheckRow(props: {
  label: string
  checked: boolean
  onPress: () => void
  detail?: string
  /** A 24 mark before the label, e.g. a repo's colour dot. */
  leading?: ReactNode
  radio?: boolean
  disabled?: boolean
}) {
  return (
    <ListRow
      title={props.label}
      subtitle={props.detail}
      leading={props.leading ? { kind: 'custom', node: props.leading, width: 24 } : undefined}
      selected={props.checked}
      role={props.radio ? 'radio' : 'checkbox'}
      disabled={props.disabled}
      onPress={props.onPress}
    />
  )
}

/** A grouped ListSection inside a container (a drawer, a padded page) already 16 in from the edges. */
export function PaddedListSection({ className, ...props }: ListSectionProps) {
  return <ListSection {...props} className={cn('-mx-4', className)} />
}

/** A grouped section's card alone (card, radius lg, hairlines inset to the text), for a page that
 *  places its own header. */
export function OptionCard({ children }: { children: ReactNode }) {
  const rows = Children.toArray(children).filter(isValidElement)
  return (
    <View className="overflow-hidden rounded-lg bg-card">
      {rows.map((row, index) => (
        <ListRowSeparatorContext value={index < rows.length - 1} key={String(row.key)}>
          {row}
        </ListRowSeparatorContext>
      ))}
    </View>
  )
}

export function ChoiceRows<Id extends string>(props: {
  choices: readonly WorkspaceViewChoice<Id>[]
  selected: Id
  onSelect: (id: Id) => void
  disabled?: boolean
}) {
  return (
    <OptionCard>
      {props.choices.map((choice) => (
        <CheckRow
          key={choice.id}
          label={choice.label}
          detail={choice.description}
          radio
          checked={choice.id === props.selected}
          disabled={props.disabled}
          onPress={() => props.onSelect(choice.id)}
        />
      ))}
    </OptionCard>
  )
}

export function SwitchRow(props: {
  label: string
  value: boolean
  onChange: (value: boolean) => void
  indent?: boolean
  detail?: string
  disabled?: boolean
  /** When the label alone does not say what the switch does. */
  accessibilityLabel?: string
}) {
  return (
    <ListRow
      title={props.label}
      subtitle={props.detail}
      // An empty leading slot indents the row under the option it qualifies.
      leading={props.indent ? { kind: 'iconSpace' } : undefined}
      disabled={props.disabled}
      toggle={{
        value: props.value,
        onValueChange: props.onChange,
        accessibilityLabel: props.accessibilityLabel ?? props.label
      }}
    />
  )
}

/** `detail` puts the value under the label, for one too long to share its line. */
export function DrillRow(props: {
  label: string
  value: string
  onPress: () => void
  detail?: boolean
  disabled?: boolean
  /** Opens a picker over this page instead of pushing one. */
  picker?: boolean
}) {
  return (
    <ListRow
      title={props.label}
      value={(!props.detail && props.value) || undefined}
      subtitle={(props.detail && props.value) || undefined}
      accessibilityLabel={props.detail ? `${props.label}, ${props.value}` : undefined}
      // Value and chevron: the row pushes a page or opens a picker.
      navigates
      onPress={props.onPress}
      disabled={props.disabled}
    />
  )
}
