import { useEffect, useMemo, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ChevronDown } from 'lucide-react-native'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { DisclosureChevron } from '../../components/list/DisclosureChevron'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useAccessibilityAnnouncer } from '../../platform/accessibility/accessibility-announcer'
import { useRefreshHint } from '../../query/refresh-hint'
import { spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { legacyListingOmissions } from '../../worktree/catalog/hosted-worktree-catalog-listing'
import {
  canRetryHostCatalogFailure,
  worktreeDisplayAdmitted,
  type HostCatalogFailure,
  type HostWorktreeDisplay
} from '../catalog/host-worktree-display'
import type { hostCatalogDependencies } from './host-catalog-dependencies'

type Notice = {
  title: string
  details: (readonly [key: string, text: string])[]
  retryable: boolean
}

export function useHostCatalogNotice({
  owner,
  display,
  failure,
  dependencies,
  hostLabelById,
  hostName
}: {
  owner: string | undefined
  display: HostWorktreeDisplay
  failure: HostCatalogFailure | null
  dependencies: ReturnType<typeof hostCatalogDependencies>
  hostLabelById: ReadonlyMap<ExecutionHostId, string>
  hostName: string
}) {
  const t = useMobileTranslation()
  const listing = worktreeDisplayAdmitted(display) ? display.listing : undefined
  const notice = useMemo<Notice | null>(() => {
    const unknown = listing?.coverage?.unknown ?? []
    const omitted = listing?.mode === 'legacy' ? legacyListingOmissions(listing) : []
    const mismatched = listing ? dependencies.mismatched : null
    if (
      !owner ||
      (!failure &&
        !listing?.truncated &&
        !listing?.coverage?.overflow &&
        unknown.length === 0 &&
        omitted.length === 0 &&
        !mismatched?.size)
    ) {
      return null
    }

    const affected = new Map<string, string>()
    for (const [key] of unknown) {
      affected.set(key, dependencies.names.get(key) ?? key.split('\0').at(-1) ?? key)
    }
    for (const [key, name] of mismatched ?? []) {
      affected.set(key, name)
    }
    for (const hostId of omitted) {
      affected.set(`host:${hostId}`, hostId)
    }

    const details: Notice['details'] = []
    if (listing?.truncated) {
      details.push([
        'loaded',
        t(
          'worktree.hostWorkspaceListStates.loadedOfTotal',
          'Loaded {{enumerated}} of {{totalCount}}',
          {
            enumerated: listing.enumerated,
            totalCount: listing.totalCount
          }
        )
      ])
    }
    let named = 0
    for (const [key, name] of affected) {
      if (named === 5) {
        break
      }
      const host = key.startsWith('host:') ? parseExecutionHostId(key.slice(5)) : null
      const label = host && (hostLabelById.get(host.id) || (host.kind === 'local' && hostName))
      details.push([key, label || (host ? host.id : name)])
      named += 1
    }
    if (affected.size > 5) {
      details.push([
        'more',
        t('worktree.hostWorkspaceListStates.moreAffected', 'and {{count}} more', {
          count: affected.size - 5
        })
      ])
    }
    if (failure) {
      details.push(['failure', failure.code])
    }

    const tooLarge =
      failure?.code === 'page_row_too_large' || failure?.code === 'page_envelope_too_large'
    return {
      title: tooLarge
        ? t(
            'worktree.hostWorkspaceListStates.workspaceTooLarge',
            'A workspace is too large to load.'
          )
        : t('worktree.hostWorkspaceListStates.loadIncomplete', "Couldn't load all workspaces"),
      details,
      retryable: failure ? canRetryHostCatalogFailure(failure) : !listing?.truncated
    }
  }, [owner, listing, failure, dependencies, hostLabelById, hostName, t])

  const holding = useRefreshHint(notice !== null, { immediate: true, owner })
  const [held, setHeld] = useState({ owner, notice })
  const [expanded, setExpanded] = useState(false)
  const shown = notice ?? (owner && holding && held.owner === owner ? held.notice : null)
  if (held.owner !== owner || (notice && notice !== held.notice) || (!shown && held.notice)) {
    setHeld({ owner, notice })
    if (held.owner !== owner || !shown) {
      setExpanded(false)
    }
  }
  return { shown, expanded: expanded && held.owner === owner, setExpanded }
}

export function HostCatalogAnnouncement({ title }: { title: string }) {
  const styles = useThemedStyles(stylesSheet)
  const [entryTitle] = useState(title)
  const [liveText, setLiveText] = useState('')
  const announce = useAccessibilityAnnouncer()
  const announcement = useRef<Promise<boolean> | null>(null)
  useEffect(() => {
    let mounted = true
    announcement.current ??= announce(entryTitle)
    void announcement.current.then((spoken) => {
      if (mounted && !spoken) {
        setLiveText(entryTitle)
      }
    })
    return () => {
      mounted = false
    }
  }, [announce, entryTitle])

  return (
    <View style={styles.liveRegion} pointerEvents="none" accessibilityLiveRegion="polite">
      <Text>{liveText}</Text>
    </View>
  )
}

export function HostCatalogNotice({
  notice,
  expanded,
  setExpanded,
  retry
}: {
  notice: Notice
  expanded: boolean
  setExpanded: (value: boolean) => void
  retry: () => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  return (
    <View style={styles.notice}>
      <Text style={styles.title}>{notice.title}</Text>
      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          aria-expanded={expanded}
          style={styles.actionTarget}
          onPress={() => setExpanded(!expanded)}
        >
          <Text style={styles.action}>{t('common.details', 'Details')}</Text>
          <View accessible={false} aria-hidden>
            <DisclosureChevron expanded={expanded} collapsedDeg={-90} expandedDeg={0}>
              <ChevronDown size={14} color={colors.textMuted} />
            </DisclosureChevron>
          </View>
        </Pressable>
        {notice.retryable && (
          <Pressable accessibilityRole="button" style={styles.actionTarget} onPress={retry}>
            <Text style={styles.action}>{t('common.retry', 'Retry')}</Text>
          </Pressable>
        )}
      </View>
      {expanded && (
        <View>
          {notice.details.map(([key, text]) => (
            <Text key={key} style={styles.detail}>
              {text}
            </Text>
          ))}
        </View>
      )}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  notice: { paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  title: { color: colors.textSecondary, fontSize: typography.bodySize },
  actions: { flexDirection: 'row', gap: spacing.md },
  actionTarget: {
    minHeight: 44,
    minWidth: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs
  },
  action: { color: colors.textPrimary, fontSize: typography.metaSize },
  detail: { color: colors.textMuted, fontSize: typography.metaSize },
  liveRegion: { position: 'absolute', width: 1, height: 1, overflow: 'hidden', opacity: 0 }
}))
