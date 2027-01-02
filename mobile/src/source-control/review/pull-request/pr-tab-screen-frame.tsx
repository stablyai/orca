import type { ReactNode } from 'react'
import { View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { ChevronLeft } from 'lucide-react-native'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { NavBar } from '../../../components/nav-bar/NavBar'
import { NavBarButton } from '../../../components/nav-bar/NavBarButton'
import { MobileLoadErrorState, MobileStateView } from '../../../components/feedback/MobileStateView'
import { RouteOfflineBanner } from '../../../components/host-connection/RouteOfflineBanner'
import type { PrSidebarProvider } from './mobile-pr-sidebar-state'
import type { MobilePrTab } from './use-mobile-pr-tab'

export type ScreenProps = {
  tab: MobilePrTab
  onBack: () => void
  bottomInset?: number
  /** Opens a PR file in the app's diff; without it, file links fall back to GitHub. */
  onOpenFile?: (filePath: string) => void
  /** The finger is on this file's row. */
  onPressInFile?: (filePath: string) => void
}

export function ScreenFrame({
  title,
  subtitle,
  onBack,
  backLabel,
  provider,
  trailing,
  create,
  children,
  footer
}: {
  title: string
  subtitle?: string
  onBack: () => void
  backLabel?: string
  provider?: PrSidebarProvider
  trailing?: ReactNode
  create?: ReactNode
  children: ReactNode
  footer?: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <View style={styles.screen}>
      <SafeAreaView edges={['top']}>
        <NavBar
          leading={
            <NavBarButton
              icon={ChevronLeft}
              onPress={onBack}
              accessibilityLabel={
                backLabel ??
                (provider === 'gitlab'
                  ? t('common.back', 'Back')
                  : t('pullRequest.screens.back', 'Back to pull request'))
              }
            />
          }
          title={title}
          subtitle={subtitle}
          trailing={trailing}
          create={create}
        />
      </SafeAreaView>
      <RouteOfflineBanner />
      {children}
      {footer}
    </View>
  )
}

// A pushed screen outlives the read that opened it: show a failed refresh, not an endless spinner.
export function NotReady({ tab }: { tab: MobilePrTab }) {
  const t = useMobileTranslation()
  const { state } = tab
  const isGitLab = tab.provider === 'gitlab'
  if (state.kind === 'error' || state.kind === 'blocked') {
    return (
      <MobileLoadErrorState
        error={state.message}
        onRetry={() => tab.refetch({ includeDetails: true })}
      />
    )
  }
  if (state.kind === 'none') {
    return (
      <MobileStateView
        title={
          isGitLab
            ? t(
                'pullRequest.prSidebarCreateEmptyState.currentBranchNotLinkedMr',
                'The current branch is not linked to an open MR.'
              )
            : t('pullRequest.screens.noPullRequest', 'This branch has no pull request now.')
        }
      />
    )
  }
  return (
    <MobileStateView
      loading
      title={
        isGitLab
          ? t('components.prSidebar.loadingMr', 'Loading merge request…')
          : t('components.prSidebar.loading', 'Loading pull request…')
      }
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  screen: { flex: 1, backgroundColor: colors.bgBase }
}))
