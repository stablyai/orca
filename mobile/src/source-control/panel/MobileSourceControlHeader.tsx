import { useRef, useState, type ReactNode } from 'react'
import type { HostInstance } from 'react-native'
import { ChevronLeft, ExternalLink, MoreHorizontal, RefreshCw, X } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { NavBar } from '../../components/nav-bar/NavBar'
import { IconButton } from '../../ui/components/IconButton'
import { Menu } from '../../ui/components/Menu'
import { View } from '../../ui/primitives'
import { useRefreshHint } from '../../query/refresh-hint'

type Props = {
  embedded: boolean
  worktreeLabel: string
  ioBusy: boolean
  /** Shown rows are being re-read; the line waits out quick reads. */
  refreshing: boolean
  onBack: () => void
  /** Back to the screen this hub was opened over in place, e.g. a folder's list; drawn beside dock Close. */
  backInPlace?: { onPress: () => void; label: string }
  // Dock dismissal does not pop a route; keep it separate from Back.
  onClose: () => void
  onRefresh: () => void
  // Keep open-on-web in the header while the PR body scrolls.
  onOpenPrWeb?: () => void
  prNumber?: number | null
  /** The Changes / Pull Request / Commits switch, under the title like every other screen's. */
  accessory?: ReactNode
  /** The active tab's own menu, e.g. the PR tab's; replaces the default refresh/open items. */
  menuGroups?: ActionSheetAction[][] | null
  /** The active tab is a grouped page: the bar takes its grey. */
  grouped?: boolean
}

export function MobileSourceControlHeader({
  embedded,
  worktreeLabel,
  ioBusy,
  refreshing,
  onBack,
  backInPlace,
  onClose,
  onRefresh,
  onOpenPrWeb,
  prNumber = null,
  accessory,
  menuGroups = null,
  grouped = false
}: Props) {
  const t = useMobileTranslation()
  // Here, not in the panel, so the hint's timers re-render only the bar.
  const showRefreshLine = useRefreshHint(refreshing)
  const moreRef = useRef<HostInstance>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const actions: ActionSheetAction[] = [
    {
      id: 'refresh',
      label: t('sourceControl.header.refresh', 'Refresh'),
      icon: RefreshCw,
      disabled: ioBusy,
      onPress: onRefresh
    },
    ...(onOpenPrWeb
      ? [
          {
            id: 'openPrWeb',
            label:
              prNumber != null
                ? t(
                    'sourceControl.header.openNumberedPrWeb',
                    'Open pull request #{{number}} on the web',
                    { number: prNumber }
                  )
                : t('sourceControl.header.openPrWeb', 'Open pull request on the web'),
            icon: ExternalLink,
            closeBeforePress: true,
            onPress: onOpenPrWeb
          }
        ]
      : [])
  ]
  const closeButton = (
    <IconButton
      icon={X}
      onPress={onClose}
      accessibilityLabel={t('sourceControl.header.close', 'Close source control')}
    />
  )
  return (
    <>
      <NavBar
        grouped={grouped}
        // Dock dismissal and route Back have distinct semantics.
        leading={
          backInPlace ? (
            <IconButton
              icon={ChevronLeft}
              onPress={backInPlace.onPress}
              accessibilityLabel={backInPlace.label}
            />
          ) : embedded ? (
            closeButton
          ) : (
            <IconButton
              icon={ChevronLeft}
              onPress={onBack}
              accessibilityLabel={t('sourceControl.header.backToSession', 'Back to session')}
            />
          )
        }
        title={t('sourceControl.header.title', 'Source Control')}
        subtitle={worktreeLabel}
        accessory={accessory}
        refreshing={showRefreshLine}
        trailing={
          <>
            {backInPlace && embedded ? closeButton : null}
            {/* The menu anchors to a host view; IconButton takes no ref. */}
            <View ref={moreRef} collapsable={false}>
              <IconButton
                icon={MoreHorizontal}
                onPress={() => setMenuOpen(true)}
                accessibilityLabel={t(
                  'sourceControl.header.moreActions',
                  'More source control actions'
                )}
              />
            </View>
          </>
        }
      />
      <Menu
        visible={menuOpen}
        anchorRef={moreRef}
        groups={menuGroups ?? [actions]}
        onClose={() => setMenuOpen(false)}
      />
    </>
  )
}
