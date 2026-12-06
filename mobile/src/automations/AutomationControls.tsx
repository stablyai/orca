import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { Children, isValidElement, type ReactNode } from 'react'
import { Plus } from 'lucide-react-native'
import { describeLoadError } from '../components/feedback/load-error-description'
import { useSheetPageTop } from '../components/nav-bar/sheet-page-scroll'
import { MobileLoadErrorState } from '../components/feedback/MobileStateView'
import { HostUpdateNotice } from '../host-update-notice/HostUpdateNotice'
import { IconButton } from '../ui/components/IconButton'
import { ListRowSeparatorContext } from '../ui/components/ListRow'
import { ListSection } from '../ui/components/ListSection'
import { SegmentedControl } from '../ui/components/SegmentedControl'
import { SheetHeader, type SheetHeaderAction } from '../ui/components/sheet-header'
import { Text } from '../ui/components/Text'
import { ChevronRightGlyph } from '../ui/glyphs'
import { Icon } from '../ui/icon'
import { cn, MotionSurface, Pressable, View } from '../ui/primitives'
import { pressFillStyle } from '../ui/press'
import { useUiColors } from '../ui/theme/use-ui-colors'

export type AutomationHeaderBar = {
  /** On a pushed page: the way back to the list, in place of the tabs. An automation's page shows
   *  its name over its next run; a run's page names it inline and heads its content with the rest. */
  page?: { kind: 'automation' | 'run'; title: string; subtitle: string; onBack: () => void }
  trailing?: ReactNode
}

/** The list's bar button that starts a new automation. */
export function AutomationNewButton(props: { disabled: boolean; onPress: () => void }) {
  const t = useMobileTranslation()
  return (
    <IconButton
      icon={Plus}
      accessibilityLabel={t('automations.mobile.newAutomation', 'New automation')}
      onPress={props.onPress}
      disabled={props.disabled}
    />
  )
}

/** Footnote text under a group (or above the first one), in red for a failure. */
export function AutomationNote(props: {
  children: ReactNode
  error?: boolean
  className?: string
}) {
  const error = props.error === true
  return (
    <View className={props.className ?? 'px-8 pt-2'}>
      <Text
        variant="footnote"
        tone={error ? 'danger' : 'muted'}
        accessibilityRole={error ? 'alert' : undefined}
        // Android announces newly shown text only through a live region.
        accessibilityLiveRegion={error ? 'polite' : undefined}
      >
        {props.children}
      </Text>
    </View>
  )
}

/** Above the content: offline, a failed action, or a list that never loaded. */
export function AutomationCatalogNotes(props: {
  connected: boolean
  error: string | null
  /** The error is a computer too old for phone automations. */
  hostOutdated: boolean
  failedLoad: boolean
  onRetry: (() => void) | null
}) {
  const t = useMobileTranslation()
  return (
    <>
      {!props.connected ? (
        <AutomationNote className="px-8 pt-4">
          {t('automations.mobile.offlineSaved', 'Offline. Showing saved automations.')}
        </AutomationNote>
      ) : null}
      {props.hostOutdated ? (
        <ListSection first>
          <HostUpdateNotice
            variant="row"
            feature={t('automations.mobile.needsNewerOrca', 'Needed to run automations here')}
          />
        </ListSection>
      ) : props.failedLoad ? (
        <MobileLoadErrorState error={props.error} onRetry={props.onRetry} />
      ) : props.error ? (
        <AutomationNote error className="px-8 pt-4">
          {describeLoadError(props.error, t).message}
        </AutomationNote>
      ) : null}
    </>
  )
}

// The bar's Automations / Runs switch, on the screen margin under the bar.
export function AutomationTabs(props: {
  selected: 'automations' | 'runs'
  onSelect: (tab: 'automations' | 'runs') => void
  disabled: boolean
}) {
  const t = useMobileTranslation()
  return (
    <SegmentedControl
      tabs
      className="mx-4 mt-2"
      segments={[
        {
          value: 'automations',
          label: t('automations.mobile.automations', 'Automations'),
          disabled: props.disabled
        },
        { value: 'runs', label: t('automations.mobile.runs', 'Runs'), disabled: props.disabled }
      ]}
      selected={props.selected}
      onSelect={props.onSelect}
    />
  )
}

/** A form sheet's select field: label over a filled control naming the choice. Without `onPress`
 *  it only shows the value. */
export function AutomationSelectField(props: {
  label?: string
  value: string
  /** A mark before the value, e.g. the agent's icon. */
  leading?: ReactNode
  onPress?: () => void
  disabled?: boolean
  accessibilityLabel?: string
}) {
  const colors = useUiColors()
  const disabled = props.disabled === true
  const interactive = props.onPress !== undefined
  const control = (pressed: boolean) => (
    <MotionSurface
      className="h-11 flex-row items-center gap-2 rounded-md px-3"
      style={pressFillStyle(pressed && !disabled, colors.fillPressed, colors.fill)}
    >
      {props.leading}
      <Text numberOfLines={1} tone={disabled ? 'faint' : 'foreground'} className="min-w-0 flex-1">
        {props.value}
      </Text>
      {interactive ? (
        <Icon icon={ChevronRightGlyph} size={20} color={colors.faintForeground} />
      ) : null}
    </MotionSurface>
  )
  const label =
    props.accessibilityLabel ?? (props.label ? `${props.label}, ${props.value}` : props.value)
  return (
    <View className="gap-2">
      {props.label ? (
        <Text variant="footnote" tone={disabled ? 'faint' : 'muted'}>
          {props.label}
        </Text>
      ) : null}
      {interactive ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityState={{ disabled }}
          disabled={disabled}
          onPress={props.onPress}
        >
          {({ pressed }) => control(pressed)}
        </Pressable>
      ) : (
        <View accessible accessibilityLabel={label}>
          {control(false)}
        </View>
      )}
    </View>
  )
}

/** A run of fields in a form sheet, headed (when it has a header) as ListSection heads a group. */
export function AutomationFormSection(props: { header?: string; children: ReactNode }) {
  return (
    <View>
      {props.header ? (
        <View className="px-4 pb-2">
          <Text variant="footnote" tone="muted" accessibilityRole="header" numberOfLines={1}>
            {props.header}
          </Text>
        </View>
      ) : null}
      <View className="gap-6">{props.children}</View>
    </View>
  )
}

/** Rows inside a form sheet (a toggle, an action, a list of events), on the fields' fill. */
export function AutomationFormGroup(props: { children: ReactNode; className?: string }) {
  const rows = Children.toArray(props.children).filter(isValidElement)
  return (
    <View className={cn('overflow-hidden rounded-md bg-fill', props.className)}>
      {rows.map((row, index) => (
        <ListRowSeparatorContext value={index < rows.length - 1} key={String(row.key)}>
          {row}
        </ListRowSeparatorContext>
      ))}
    </View>
  )
}

/** Paper's form header, starting the sheet's scroll at the top when it opens, as the old one did. */
export function AutomationFormHeader(props: {
  title: string
  cancel: SheetHeaderAction
  confirm?: SheetHeaderAction
}) {
  useSheetPageTop(props.title)
  return (
    <SheetHeader kind="form" title={props.title} cancel={props.cancel} confirm={props.confirm} />
  )
}
