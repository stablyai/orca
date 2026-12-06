import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { legacyListingOmissions } from '../../worktree/catalog/hosted-worktree-catalog-listing'
import type { HostCatalogFailure, HostWorktreeDisplay } from '../catalog/host-worktree-display'
import { worktreeDisplayAdmitted } from '../catalog/host-worktree-display'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { spacing, typography } from '../../theme/mobile-theme'
import type { hostCatalogDependencies } from './host-catalog-dependencies'

export function HostCatalogNotice(props: {
  display: HostWorktreeDisplay
  failure: HostCatalogFailure | null
  dependencies: ReturnType<typeof hostCatalogDependencies>
  retry: () => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const [details, setDetails] = useState(false)
  const { display, failure, dependencies } = props
  const listing = worktreeDisplayAdmitted(display) ? display.listing : undefined
  const unknown = listing?.coverage?.unknown ?? []
  const omitted = listing?.mode === 'legacy' ? legacyListingOmissions(listing) : []
  const partial =
    listing &&
    (listing.truncated ||
      listing.coverage?.overflow ||
      unknown.length ||
      omitted.length ||
      dependencies.mismatched.size)
  if (!failure && !partial) {
    return null
  }
  const affected = new Map<string, string>()
  for (const [key] of unknown) {
    affected.set(key, dependencies.names.get(key) ?? key.split('\0').at(-1) ?? key)
  }
  for (const [key, name] of dependencies.mismatched) {
    affected.set(key, name)
  }
  for (const hostId of omitted) {
    affected.set(`host:${hostId}`, hostId)
  }
  const tooLarge =
    failure?.code === 'page_row_too_large' || failure?.code === 'page_envelope_too_large'
  const retryable = failure ? failure.retryable : !listing?.truncated
  return (
    <View style={styles.notice} accessibilityLiveRegion="polite">
      <Text style={styles.title}>
        {tooLarge
          ? t(
              'worktree.hostWorkspaceListStates.workspaceTooLarge',
              'A workspace is too large to load.'
            )
          : t('worktree.hostWorkspaceListStates.loadIncomplete', "Couldn't load all workspaces")}
      </Text>
      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: details }}
          onPress={() => setDetails(!details)}
        >
          <Text style={styles.action}>{t('common.details', 'Details')}</Text>
        </Pressable>
        {retryable && (
          <Pressable accessibilityRole="button" onPress={props.retry}>
            <Text style={styles.action}>{t('common.retry', 'Retry')}</Text>
          </Pressable>
        )}
      </View>
      {details && (
        <View>
          {listing?.truncated && (
            <Text style={styles.detail}>
              {t(
                'worktree.hostWorkspaceListStates.loadedOfTotal',
                'Loaded {{enumerated}} of {{totalCount}}',
                {
                  enumerated: listing.enumerated,
                  totalCount: listing.totalCount
                }
              )}
            </Text>
          )}
          {[...affected].slice(0, 5).map(([key, name]) => (
            <Text key={key} style={styles.detail}>
              {name}
            </Text>
          ))}
          {affected.size > 5 && (
            <Text style={styles.detail}>
              {t('worktree.hostWorkspaceListStates.moreAffected', 'and {{count}} more', {
                count: affected.size - 5
              })}
            </Text>
          )}
          {failure && <Text style={styles.detail}>{failure.code}</Text>}
        </View>
      )}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  notice: { paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  title: { color: colors.textSecondary, fontSize: typography.bodySize },
  actions: { flexDirection: 'row', gap: spacing.md },
  action: { color: colors.textPrimary, fontSize: typography.metaSize, paddingVertical: spacing.sm },
  detail: { color: colors.textMuted, fontSize: typography.metaSize }
}))
