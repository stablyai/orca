import { Spinner } from '../../ui/components/Progress'
import { Text } from '../../ui/components/Text'
import { View } from '../../ui/primitives'
import type { SectionPendingCreation } from '../../worktree/workspace-list/workspace-list-types'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

// Match the workspace row's padding and indicator column so completion does not shift the row.
export function HostPendingCreationRow({ creation }: { creation: SectionPendingCreation }) {
  const t = useMobileTranslation()
  return (
    <View
      className="flex-row items-center border-l-2 border-transparent py-3 pr-4 pl-4"
      accessibilityRole="progressbar"
    >
      <View className="mr-2 w-5 items-center">
        <Spinner />
      </View>
      <View className="flex-1">
        <Text variant="body" weight="semibold" tone="muted" numberOfLines={1}>
          {t('hostScreen.hostPendingCreationRow.creatingWorkspace', 'Creating workspace…')}
        </Text>
        {creation.repoName ? (
          <Text variant="footnote" tone="muted" numberOfLines={1} className="mt-0.5">
            {creation.repoName}
          </Text>
        ) : null}
      </View>
    </View>
  )
}
