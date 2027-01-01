import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { Translate } from '../i18n/mobile-i18n'
import type { ReactNode } from 'react'
import { MobileSegmentedControl } from '../components/controls/MobileSegmentedControl'
import { Plus } from 'lucide-react-native'
import { describeLoadError } from '../components/feedback/load-error-description'
import { MobileLoadErrorState } from '../components/feedback/MobileStateView'
import { asNavBarButton, NavBarButton } from '../components/nav-bar/NavBarButton'
import { SettingsNote } from '../settings/settings-screen-frame'
import { ListGroup } from '../components/list/ListGroup'
import { automationStylesSheet as stylesSheet } from './automation-styles'
import { foldListButton, type OwnListBeside } from '../layout/list-beside'
import { useThemedStyles } from '../theme/themed-styles'
import { HostUpdateNotice } from '../host-update-notice/HostUpdateNotice'

export type AutomationHeaderBar = {
  /** On an automation's page: its name, next run and the way back to the list, in place of the tabs; none while the list stands beside it. */
  page?: { title: string; subtitle?: string; onBack: (() => void) | null }
  trailing?: ReactNode
  /** New automation. */
  create?: ReactNode
}

/** The list's bar: New, or beside a page folding the list away. */
export const automationListBar = (
  { own, pageBeside }: { own: OwnListBeside; pageBeside: boolean },
  disabled: boolean,
  onNew: () => void
): AutomationHeaderBar => ({
  trailing: foldListButton(own, pageBeside),
  create: own.beside ? undefined : <AutomationNewButton disabled={disabled} onPress={onNew} />
})

function AutomationNewButton(props: { disabled: boolean; onPress: () => void }) {
  const t = useMobileTranslation()
  return (
    <NavBarButton
      icon={Plus}
      accessibilityLabel={t('automations.mobile.newAutomation', 'New automation')}
      onPress={props.onPress}
      disabled={props.disabled}
    />
  )
}
asNavBarButton(AutomationNewButton)

/** Above the content: a failed action, or a list that never loaded. */
export function AutomationCatalogNotes(props: {
  error: string | null
  /** The error is a computer too old for phone automations. */
  hostOutdated: boolean
  failedLoad: boolean
  onRetry: (() => void) | null
}) {
  const t = useMobileTranslation()
  return props.hostOutdated ? (
    <ListGroup>
      <HostUpdateNotice
        variant="row"
        feature={t('automations.mobile.needsNewerOrca', 'Needed to run automations here')}
      />
    </ListGroup>
  ) : props.failedLoad ? (
    <MobileLoadErrorState error={props.error} onRetry={props.onRetry} />
  ) : props.error ? (
    <SettingsNote error>{describeLoadError(props.error, t).message}</SettingsNote>
  ) : null
}

// The bar's Automations / Runs switch, inset like Source Control's.
/** A page opened on one target shows no list, so its bar only goes back; on its runs it names
 *  the automation they belong to. */
export function automationRootedListBar(
  runs: boolean,
  automationName: string | undefined,
  onBack: () => void,
  t: Translate
): AutomationHeaderBar {
  const title = runs ? t('automations.mobile.runs', 'Runs') : ''
  return { page: { title, subtitle: runs ? automationName : undefined, onBack } }
}

export function AutomationTabs(props: {
  selected: 'automations' | 'runs'
  onSelect: (tab: 'automations' | 'runs') => void
  disabled: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <MobileSegmentedControl
      fill
      tabs
      style={styles.tabs}
      segments={[
        { value: 'automations', label: t('automations.mobile.automations', 'Automations') },
        { value: 'runs', label: t('automations.mobile.runs', 'Runs') }
      ]}
      selected={props.selected}
      onSelect={props.onSelect}
      disabled={props.disabled}
    />
  )
}
