import { ScrollView, View } from 'react-native'
import { ChevronLeft, CircleDashed } from 'lucide-react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { SectionHeader } from '../../components/list/ListGroup'
import { MobileMarkdown } from '../../components/markdown/MobileMarkdown'
import { NavBar } from '../../components/nav-bar/NavBar'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useBackClaim } from '../../navigation/use-back-claim'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { projectRowStatusLabel } from '../item-detail/mobile-tasks-item-mapping'
import { TaskPageHeading } from '../item-detail/task-page-heading'
import { useTaskAge } from '../item-detail/use-task-age'
import type { GitHubProjectRow } from '../mobile-tasks-view-state-types'

/** A board's draft: only its title and text until it becomes an issue. */
export function ProjectDraftPage({
  draft,
  projectTitle,
  onBack
}: {
  draft: GitHubProjectRow
  projectTitle: string | undefined
  /** Null while the board stands beside it. */
  onBack: (() => void) | null
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const updated = useTaskAge(draft.updatedAt)
  useBackClaim(
    onBack
      ? () => {
          onBack()
          return true
        }
      : null
  )
  return (
    <SafeAreaView edges={['top']} style={styles.fill}>
      <NavBar
        leading={
          onBack ? (
            <NavBarButton
              icon={ChevronLeft}
              onPress={onBack}
              accessibilityLabel={t('common.back', 'Back')}
            />
          ) : undefined
        }
        title={t('tasks.projectDetailDrawer.draftIssue', 'Draft issue')}
        subtitle={projectTitle}
      />
      <ScrollView style={styles.fill} contentContainerStyle={styles.scroll}>
        <TaskPageHeading
          title={draft.content.title}
          glyph={{ icon: CircleDashed, color: colors.textMuted }}
          status={projectRowStatusLabel(draft, t)}
          facts={[updated]}
        />
        <SectionHeader title={t('tasks.itemDetailContent.description', 'Description')} />
        <View style={styles.body}>
          <MobileMarkdown
            content={draft.content.body ?? ''}
            autoLoadRemoteImages
            fallback={t('tasks.itemReviewSections.noDescription', 'No description.')}
          />
        </View>
      </ScrollView>
    </SafeAreaView>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  fill: { flex: 1, backgroundColor: colors.bgBase },
  scroll: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xl },
  body: { paddingHorizontal: spacing.lg }
}))
