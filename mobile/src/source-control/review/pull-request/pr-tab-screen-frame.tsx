import type { ReactNode } from 'react'
import { SafeAreaView } from 'react-native-safe-area-context'
import { ChevronLeft, GitPullRequest } from 'lucide-react-native'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { NavBar } from '../../../components/nav-bar/NavBar'
import { MobileLoadErrorState } from '../../../components/feedback/MobileStateView'
import { View } from '../../../ui/primitives'
import { EmptyState } from '../../../ui/components/EmptyState'
import { IconButton } from '../../../ui/components/IconButton'
import { Spinner } from '../../../ui/components/Progress'
import type { MobilePrTab } from './use-mobile-pr-tab'

export type ScreenProps = {
  tab: MobilePrTab
  onBack: () => void
  bottomInset?: number
  /** Opens a PR file in the app's diff; without it, file links fall back to GitHub. */
  onOpenFile?: (filePath: string) => void
}

export function ScreenFrame({
  title,
  subtitle,
  onBack,
  backLabel,
  trailing,
  children,
  footer
}: {
  title: string
  subtitle?: string
  onBack: () => void
  backLabel?: string
  trailing?: ReactNode
  children: ReactNode
  footer?: ReactNode
}) {
  const t = useMobileTranslation()
  return (
    <View className="flex-1 bg-background">
      <SafeAreaView edges={['top']}>
        <NavBar
          leading={
            <IconButton
              icon={ChevronLeft}
              onPress={onBack}
              accessibilityLabel={
                backLabel ?? t('pullRequest.screens.back', 'Back to pull request')
              }
            />
          }
          title={title}
          subtitle={subtitle}
          trailing={trailing}
        />
      </SafeAreaView>
      {children}
      {footer}
    </View>
  )
}

// A pushed screen outlives the read that opened it: show a failed refresh, not an endless spinner.
export function NotReady({ tab }: { tab: MobilePrTab }) {
  const t = useMobileTranslation()
  const { state } = tab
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
      <EmptyState
        icon={GitPullRequest}
        title={t('pullRequest.screens.noPullRequest', 'This branch has no pull request now.')}
      />
    )
  }
  return (
    <View className="flex-1 items-center justify-center">
      <Spinner label={t('components.prSidebar.loading', 'Loading pull request…')} />
    </View>
  )
}
