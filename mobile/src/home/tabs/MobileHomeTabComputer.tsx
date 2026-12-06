import { useState, type ReactNode } from 'react'
import { PickerModal, type PickerOption } from '../../components/sheets/PickerModal'
import { Text } from '../../ui/components/Text'
import { ChevronDownGlyph } from '../../ui/glyphs'
import { Icon } from '../../ui/icon'
import { View, Pressable } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { ConnectionDot } from '../home-row'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { HostProfile } from '../../host-catalog/host-profile'

/** The desktop a per-desktop tab shows; it stays put until the user picks another or it is unpaired. */
export function useHomeTabHost(hosts: readonly HostProfile[], preferred: readonly HostProfile[]) {
  const [picked, setPicked] = useState<string | null>(null)
  const host =
    hosts.find((candidate) => candidate.id === picked) ?? preferred[0] ?? hosts[0] ?? null
  return { host, pick: setPicked }
}

/** The computer a Home tab shows, named under its title; `choose` is absent with nothing to choose from. */
export type HomeTabComputer = {
  label: string
  /** The shown computer's connection, as its dot; none for every computer at once. */
  state: ConnectionState | null
  choose: (() => void) | null
  accessibilityLabel: string
}

/** The tab's computer and the sheet that picks another; one option leaves it a plain label. */
export function useHomeTabComputer(props: {
  label: string
  state: ConnectionState | null
  pickerTitle: string
  options: PickerOption[]
  selected: string
  onPick: (value: string) => void
  /** "{{desktop}}, choose another computer" */
  chooseLabel: string
}): { computer: HomeTabComputer; picker: ReactNode } {
  const [open, setOpen] = useState(false)
  const choosable = props.options.length > 1
  return {
    computer: {
      label: props.label,
      state: props.state,
      choose: choosable ? () => setOpen(true) : null,
      accessibilityLabel: choosable ? props.chooseLabel : props.label
    },
    picker: choosable ? (
      <PickerModal
        visible={open}
        title={props.pickerTitle}
        options={props.options}
        selected={props.selected}
        onSelect={props.onPick}
        onClose={() => setOpen(false)}
      />
    ) : null
  }
}

// Grows the 20 pt line to a 44 pt target into the room around it without moving anything.
const LINE_HIT_SLOP = { top: 12, bottom: 12, left: 8, right: 8 } as const

/** The line under a tab's large title, as a computer page's status line: dot, name, and a chevron to choose. */
export function MobileHomeTabComputerLine({ computer }: { computer: HomeTabComputer }) {
  const colors = useUiColors()
  const content = (pressed: boolean) => (
    <View
      className={
        pressed
          ? 'shrink flex-row items-center gap-1 opacity-85'
          : 'shrink flex-row items-center gap-1'
      }
    >
      {computer.state ? <ConnectionDot state={computer.state} /> : null}
      <Text variant="subhead" tone="muted" numberOfLines={1} className="shrink">
        {computer.label}
      </Text>
      {computer.choose ? (
        <Icon icon={ChevronDownGlyph} size={16} color={colors.mutedForeground} />
      ) : null}
    </View>
  )
  if (!computer.choose) {
    return content(false)
  }
  return (
    <Pressable
      onPress={computer.choose}
      hitSlop={LINE_HIT_SLOP}
      accessibilityRole="button"
      accessibilityLabel={computer.accessibilityLabel}
      className="min-w-0 shrink self-start"
    >
      {({ pressed }) => content(pressed)}
    </Pressable>
  )
}
