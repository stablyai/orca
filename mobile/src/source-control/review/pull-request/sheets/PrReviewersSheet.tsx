import { useMemo, useState } from 'react'
import { Users, X } from 'lucide-react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { Translate } from '../../../../i18n/mobile-i18n'
import type { GitHubWorkItemDetails } from '../../../../../../src/shared/github/work-items/work-item-types'
import { getGitHubPRReviewerRows } from '../../../../../../src/shared/github/pull-requests/pr-reviewer-display'
import { useCalmConnectionState } from '../../../../transport/connection/calm-connection-state'
import {
  classifyConnection,
  verdictDisplayLabel
} from '../../../../transport/connection/connection-health'
import { useReviewerPeople } from './use-reviewer-people'
import { View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { EmptyState } from '../../../../ui/components/EmptyState'
import { IconButton } from '../../../../ui/components/IconButton'
import { ListRow } from '../../../../ui/components/ListRow'
import { ListSection } from '../../../../ui/components/ListSection'
import { Spinner } from '../../../../ui/components/Progress'
import { SearchField } from '../../../../ui/components/SearchField'
import { SheetHeader } from '../../../../ui/components/sheet-header'
import { livePrDetails, readyPrData, type MobilePrTab } from '../use-mobile-pr-tab'
import type { PrTabSheetRequest } from '../pr-tab-requests'

function reviewerStateLabel(
  item: GitHubWorkItemDetails['item'],
  login: string,
  t: Translate
): { label: string; approved: boolean } {
  const normalized = login.toLowerCase()
  if (item.reviewRequests?.some((user) => user.login.trim().toLowerCase() === normalized)) {
    return { label: t('pullRequest.reviewersSection.requested', 'Requested'), approved: false }
  }
  const review = item.latestReviews?.find(
    (entry) => entry.login.trim().toLowerCase() === normalized
  )
  switch (review?.state) {
    case 'APPROVED':
      return { label: t('pullRequest.reviewersSection.approved', 'Approved'), approved: true }
    case 'CHANGES_REQUESTED':
      return {
        label: t('pullRequest.reviewersSection.changesRequested', 'Changes requested'),
        approved: false
      }
    case 'COMMENTED':
      return { label: t('pullRequest.reviewersSection.commented', 'Commented'), approved: false }
    case 'DISMISSED':
      return { label: t('pullRequest.reviewersSection.dismissed', 'Dismissed'), approved: false }
    case 'PENDING':
      return { label: t('pullRequest.reviewersSection.pending', 'Pending'), approved: false }
    default:
      return { label: t('pullRequest.reviewersSection.reviewed', 'Reviewed'), approved: false }
  }
}

// Reviewers with remove, and a search that requests a new one; same add/remove as the old section.
export function PrReviewersSheet({
  tab,
  request
}: {
  tab: MobilePrTab
  request: PrTabSheetRequest
}) {
  const t = useMobileTranslation()
  const { actions, client, worktreeId } = tab
  const rawDetails = readyPrData(tab)?.details ?? null
  const details = livePrDetails(rawDetails)
  // A placeholder means the read failed; only null is still loading.
  const detailsFailed = rawDetails !== null && details === null
  const [query, setQuery] = useState('')
  const searching = query.trim().length > 0
  // Candidates belong to this open request's repository; closing or a PR departure ends their visit at once.
  const people = useReviewerPeople({
    hostId: tab.hostId,
    client,
    worktreeId,
    prRepo: readyPrData(tab)?.pr.prRepo ?? null,
    request: tab.sheetRequest === request ? request : null,
    search: searching
  })
  const { users, error } = people
  const { hostConnection, connState } = tab
  const presentedConnState = useCalmConnectionState(connState, hostConnection.lastConnectedAt)
  // Without candidates, an outage the calm presentation reveals explains the wait with the header's verdict.
  const connectionLabel =
    !users && !error && connState !== 'connected' && presentedConnState !== 'connected'
      ? verdictDisplayLabel(classifyConnection({ state: connState, ...hostConnection }, t), t)
      : null

  const rows = useMemo(
    () =>
      details
        ? getGitHubPRReviewerRows(details.item).map((row) => ({
            ...row,
            ...reviewerStateLabel(details.item, row.login, t)
          }))
        : [],
    [details, t]
  )
  const authoritative = useMemo(() => new Set(rows.map((r) => r.login.toLowerCase())), [rows])
  const isRequested = (login: string) =>
    actions.resolveReviewerRequested(login, authoritative.has(login.toLowerCase()))
  const visibleRows = rows.filter((row) => isRequested(row.login))
  // A click from an outgoing or departed presentation sends nothing.
  const requestReviewer = (login: string) => {
    if (tab.ownsSheet(request)) {
      actions.requestReviewer(login)
    }
  }
  const removeReviewer = (login: string) => {
    if (tab.ownsSheet(request)) {
      actions.removeReviewer(login)
    }
  }
  const approvals = rows.filter((row) => row.approved).length

  const matches = useMemo(() => {
    if (!users) {
      return []
    }
    const q = query.trim().toLowerCase()
    const author = details?.item.author?.toLowerCase()
    return users
      .filter((user) => user.login.toLowerCase() !== author)
      .filter(
        (user) =>
          user.login.toLowerCase().includes(q) || (user.name ?? '').toLowerCase().includes(q)
      )
      .slice(0, 20)
  }, [details, users, query])

  const approvalsLabel =
    approvals === 1
      ? t('pullRequest.reviewersSheet.approvals_one', '{{count}} approval', {
          count: approvals
        })
      : t('pullRequest.reviewersSheet.approvals_other', '{{count}} approvals', {
          count: approvals
        })
  const spinner = (
    <View className="items-center py-6">
      <Spinner />
    </View>
  )
  return (
    <View>
      {/* A multi-choice picker: each pick applies at once, so ✕ has nothing to discard. */}
      <SheetHeader
        kind="picker"
        title={t('pullRequest.reviewersSection.title', 'Reviewers')}
        onClose={tab.closeSheet}
        closeLabel={t('common.done', 'Done')}
      />
      <View className="px-4 pt-2">
        <SearchField
          value={query}
          onChangeText={setQuery}
          placeholder={t('pullRequest.reviewersSheet.addReviewer', 'Add a reviewer')}
          clearAccessibilityLabel={t('components.searchField.clearSearch', 'Clear search')}
        />
      </View>
      {searching ? (
        users ? (
          matches.length > 0 ? (
            <ListSection variant="plain" className="pt-2">
              {matches.map((user) => {
                const requested = isRequested(user.login)
                const busy = actions.isBusy({ kind: 'reviewer', login: user.login })
                return (
                  <ListRow
                    key={user.login}
                    title={user.name ? `${user.name} (${user.login})` : user.login}
                    selected={requested && !busy}
                    trailing={busy ? <Spinner /> : undefined}
                    onPress={
                      busy
                        ? undefined
                        : () =>
                            requested ? removeReviewer(user.login) : requestReviewer(user.login)
                    }
                  />
                )
              })}
            </ListSection>
          ) : (
            <Text variant="footnote" tone="muted" className="px-4 pt-4">
              {t('pullRequest.reviewerPickerDrawer.noMatches', 'No matching people')}
            </Text>
          )
        ) : error ? (
          <Text variant="footnote" tone="danger" className="px-4 pt-4">
            {error.message ??
              t('pullRequest.reviewerPickerDrawer.loadFailed', 'Failed to load people')}
          </Text>
        ) : connectionLabel ? (
          <Text variant="footnote" tone="muted" className="px-4 pt-4">
            {connectionLabel}
          </Text>
        ) : (
          spinner
        )
      ) : !details ? (
        detailsFailed ? (
          <Text variant="footnote" tone="danger" className="px-4 pt-4">
            {t(
              'pullRequest.reviewersSection.loadFailed',
              'Could not load reviewers. Tap refresh to try again.'
            )}
          </Text>
        ) : (
          spinner
        )
      ) : visibleRows.length === 0 ? (
        <EmptyState
          icon={Users}
          title={t('pullRequest.reviewersSection.noReviewers', 'No reviewers requested')}
          className="py-12"
        />
      ) : (
        <ListSection variant="plain" header={approvalsLabel}>
          {visibleRows.map((row) => {
            const busy = actions.isBusy({ kind: 'reviewer', login: row.login })
            return (
              <ListRow
                key={row.login}
                title={row.name ? `${row.name} (${row.login})` : row.login}
                status={{ label: row.label, tone: row.approved ? 'success' : 'neutral' }}
                trailing={
                  busy ? (
                    <View className="size-11 items-center justify-center">
                      <Spinner />
                    </View>
                  ) : (
                    <IconButton
                      icon={X}
                      onPress={() => removeReviewer(row.login)}
                      accessibilityLabel={t(
                        'pullRequest.reviewersSection.removeReviewer',
                        'Remove {{login}}',
                        { login: row.login }
                      )}
                    />
                  )
                }
              />
            )
          })}
        </ListSection>
      )}
      {actions.error ? (
        <Text variant="footnote" tone="danger" className="px-4 pt-2">
          {actions.error}
        </Text>
      ) : null}
      <View className="h-4" />
    </View>
  )
}
