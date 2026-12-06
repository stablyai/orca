import { ChevronDown } from 'lucide-react-native'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { Pressable, StyleSheet } from 'react-native'
import { NavBarSubtitleText } from '../../components/nav-bar/NavBar'
import { StatusDot } from '../../components/feedback/StatusDot'
import { PickerModal, type PickerOption } from '../../components/sheets/PickerModal'
import { pressedStyle, spacing } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { HostProfile } from '../../host-catalog/host-profile'

/** The desktop a per-desktop tab shows; it stays put until the user picks another or it is unpaired. */
export function useHomeTabHost(
  tab: 'usage' | 'automations',
  hosts: readonly HostProfile[],
  preferred: readonly HostProfile[]
) {
  const storageKey = `orca:homeTabHost:${tab}`
  const [picked, setPicked] = useState<string | null>(null)
  // Undefined until storage answers, so the latch below cannot grab a host before the saved pick loads.
  const [saved, setSaved] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    let live = true
    AsyncStorage.getItem(storageKey).then(
      (value) => live && setSaved(value),
      () => live && setSaved(null)
    )
    return () => {
      live = false
    }
  }, [storageKey])
  const find = (id: string | null | undefined) =>
    id ? hosts.find((candidate) => candidate.id === id) : undefined
  const host = find(picked) ?? find(saved) ?? preferred[0] ?? hosts[0] ?? null
  const pick = useCallback(
    (hostId: string): void => {
      setPicked(hostId)
      setSaved(hostId)
      AsyncStorage.setItem(storageKey, hostId).catch((error: unknown) =>
        console.warn('Home tab desktop could not be saved', error)
      )
    },
    [storageKey]
  )
  // Why: `preferred` is ordered by last connection, so without a saved desktop a restart for an update
  // would hand the tab to whichever desktop reconnected last. Keep the first connected one instead.
  const latchId =
    saved !== undefined && !find(picked) && !find(saved) && host && preferred.includes(host)
      ? host.id
      : null
  useEffect(() => {
    if (latchId) {
      pick(latchId)
    }
  }, [latchId, pick])
  return { host, pick }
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

// Grows the 16 pt line into PageTitle's own room around it: the 3 pt gap above (never into the
// title) and its 12 pt bottom padding, so the target is 31 pt without moving anything.
const LINE_HIT_SLOP = { top: 3, bottom: spacing.md, left: spacing.sm, right: spacing.sm } as const

/** The page title's line under a tab's name, as a computer page's status line: dot, name, and a chevron to choose. */
export function MobileHomeTabComputerLine({ computer }: { computer: HomeTabComputer }) {
  const colors = useMobileColors()
  const content = (
    <>
      {computer.state ? <StatusDot state={computer.state} /> : null}
      <NavBarSubtitleText>{computer.label}</NavBarSubtitleText>
      {computer.choose ? (
        <ChevronDown size={12} color={colors.textSecondary} strokeWidth={2.2} />
      ) : null}
    </>
  )
  if (!computer.choose) {
    return content
  }
  return (
    <Pressable
      onPress={computer.choose}
      hitSlop={LINE_HIT_SLOP}
      accessibilityRole="button"
      accessibilityLabel={computer.accessibilityLabel}
      style={({ pressed }) => [styles.line, pressed && pressedStyle]}
    >
      {content}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  // PageTitle's subtitle row: the same gap between dot, name and chevron.
  line: { flexDirection: 'row', alignItems: 'center', gap: 5, minWidth: 0, flexShrink: 1 }
})
