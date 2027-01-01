import { useMemo, useState } from 'react'
import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import { Users, X } from 'lucide-react-native'
import {
  MobileLoadErrorState,
  MobileStateView
} from '../../../../components/feedback/MobileStateView'
import { pressedStyle } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { Translate } from '../../../../i18n/mobile-i18n'
import type { GitHubWorkItemDetails } from '#shared/github/work-items/work-item-types'
import { getGitHubPRReviewerRows } from '#shared/github/pull-requests/pr-reviewer-display'
import { useCalmConnectionState } from '../../../../transport/connection/calm-connection-state'
import {
  classifyConnection,
  verdictDisplayLabel
} from '../../../../transport/connection/connection-health'
import { isSessionErrorVerdict } from '../../../../session/session-connection-verdict'
import { useReviewerPeople } from './use-reviewer-people'
import { filterReviewerCandidates } from './reviewer-candidate-search'
import { SheetHeader } from '../../../../components/nav-bar/SheetHeader'
import { ReadFirst } from '../../../../components/bottom-drawer/ReadFirst'
import { ListGroup, ListRow } from '../../../../components/list/ListGroup'
import { MobileSearchField } from '../../../../components/controls/MobileSearchField'
import { reviewerLoginKey } from '../actions/pr-action-mutation-contract'
import { livePrDetails, readyPrData, type MobilePrTab } from '../use-mobile-pr-tab'
import type { PrTabSheetRequest } from '../pr-tab-requests'
import { prSheetStylesSheet } from '../pr-tab-styles'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { WaitSpinner } from '../../../../components/feedback/WaitSpinner'

function reviewerStateLabel(
  item: GitHubWorkItemDetails['item'],
  login: string,
  requested: boolean,
  t: Translate
): { label: string; approved: boolean } {
  const normalized = reviewerLoginKey(login)
  if (requested) {
    return { label: t('pullRequest.reviewersSection.requested', 'Requested'), approved: false }
  }
  const review = item.latestReviews?.find((entry) => reviewerLoginKey(entry.login) === normalized)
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

// The label, the approval count and the remove button all follow a request while it is on its way.
function useReviewerRows(tab: MobilePrTab, details: GitHubWorkItemDetails | null, t: Translate) {
  const requestedLogins = useMemo(
    () =>
      new Set(
        details?.item.reviewRequests?.map((user) => reviewerLoginKey(user.login)).filter(Boolean)
      ),
    [details?.item.reviewRequests]
  )
  const gitlabReviewers = readyPrData(tab)?.gitlabReviewers
  const assignedLogins = useMemo(
    () =>
      tab.provider === 'gitlab'
        ? new Set(gitlabReviewers?.map((user) => reviewerLoginKey(user.username)).filter(Boolean))
        : requestedLogins,
    [gitlabReviewers, requestedLogins, tab.provider]
  )
  const hasRequest = (login: string) => assignedLogins.has(reviewerLoginKey(login))
  const isRequested = (login: string) =>
    tab.actions.resolveReviewerRequested(login, hasRequest(login))
  const isGitLab = tab.provider === 'gitlab'
  const visibleRows = details
    ? getGitHubPRReviewerRows(details.item).flatMap((row) => {
        const key = reviewerLoginKey(row.login)
        const requested = isRequested(row.login)
        // A GitHub review outlives its request; an unassigned GitLab reviewer leaves with their review.
        const shown =
          requested ||
          (isGitLab
            ? !hasRequest(row.login)
            : details.item.latestReviews?.some((entry) => reviewerLoginKey(entry.login) === key))
        return shown
          ? [
              {
                ...row,
                requested,
                ...reviewerStateLabel(
                  details.item,
                  row.login,
                  isGitLab ? requestedLogins.has(key) : requested,
                  t
                )
              }
            ]
          : []
      })
    : []
  return { visibleRows, isRequested }
}

// Reviewers with remove, and a search that requests a new one; same add/remove as the old section.
export function PrReviewersSheet({
  tab,
  request
}: {
  tab: MobilePrTab
  request: PrTabSheetRequest
}) {
  const sheetStyles = useThemedStyles(prSheetStylesSheet)
  const colors = useMobileColors()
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
    provider: readyPrData(tab)?.provider ?? tab.provider,
    hostId: tab.hostId,
    client,
    worktreeId,
    prRepo: readyPrData(tab)?.pr.prRepo ?? null,
    request: tab.sheetRequest === request ? request : null,
    search: searching
  })
  const { users } = people
  // Without a client no read can run: the sheet explains the connection instead of offering Retry.
  const error = client ? people.error : null
  const { hostConnection, connState } = tab
  const presentedConnState = useCalmConnectionState(connState, hostConnection.lastConnectedAt)
  const verdict = classifyConnection({ state: connState, ...hostConnection }, t)
  const revealed = presentedConnState !== 'connected' || isSessionErrorVerdict(verdict)
  // Without candidates, the header's verdict explains the wait, as soon as the header shows it.
  const connectionLabel =
    !users && !error && connState !== 'connected' && revealed
      ? verdictDisplayLabel(verdict, t)
      : null

  const { visibleRows, isRequested } = useReviewerRows(tab, details, t)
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
  const approvals = visibleRows.filter((row) => row.approved).length

  const matches = useMemo(() => {
    if (!users) {
      return []
    }
    return filterReviewerCandidates(users, query, details?.item.author)
  }, [details, users, query])

  return (
    <View>
      <SheetHeader
        title={t('pullRequest.reviewersSection.title', 'Reviewers')}
        subtitle={
          !details
            ? undefined
            : approvals === 1
              ? t('pullRequest.reviewersSheet.approvals_one', '{{count}} approval', {
                  count: approvals
                })
              : t('pullRequest.reviewersSheet.approvals_other', '{{count}} approvals', {
                  count: approvals
                })
        }
        trailing={{ label: t('common.done', 'Done'), symbol: 'check', onPress: tab.closeSheet }}
      />
      <View style={sheetStyles.body}>
        <MobileSearchField
          value={query}
          onChangeText={setQuery}
          placeholder={t('pullRequest.reviewersSheet.addReviewer', 'Add a reviewer')}
        />
        {searching ? (
          users ? (
            matches.length > 0 ? (
              <ListGroup>
                {matches.map((user) => {
                  const requested = isRequested(user.login)
                  return (
                    <ListRow
                      key={user.login}
                      title={user.name ? `${user.name} (${user.login})` : user.login}
                      selected={requested}
                      busy={actions.isBusy({ kind: 'reviewer', login: user.login })}
                      onPress={() =>
                        requested ? removeReviewer(user.login) : requestReviewer(user.login)
                      }
                    />
                  )
                })}
              </ListGroup>
            ) : (
              <Text style={sheetStyles.note}>
                {t('pullRequest.reviewerPickerDrawer.noMatches', 'No matching people')}
              </Text>
            )
          ) : error ? (
            <MobileLoadErrorState
              title={t('pullRequest.reviewerPickerDrawer.loadFailed', 'Failed to load people')}
              error={error.message}
              onRetry={people.retry}
            />
          ) : connectionLabel ? (
            <Text style={sheetStyles.note}>{connectionLabel}</Text>
          ) : (
            <WaitSpinner />
          )
        ) : !details ? (
          detailsFailed ? (
            <MobileLoadErrorState
              error={null}
              onRetry={() => tab.refetch({ includeDetails: true, refresh: true })}
            />
          ) : (
            <WaitSpinner />
          )
        ) : visibleRows.length === 0 ? (
          <MobileStateView
            icon={Users}
            title={t('pullRequest.reviewersSection.noReviewers', 'No reviewers requested')}
          />
        ) : (
          <ListGroup>
            {visibleRows.map((row) => (
              <ListRow
                key={row.login}
                title={row.name ? `${row.name} (${row.login})` : row.login}
                detail={
                  <Text style={[sheetStyles.state, row.approved && sheetStyles.approved]}>
                    {row.label}
                  </Text>
                }
                accessory={
                  row.requested ? (
                    <ReadFirst alike>
                      <Pressable
                        onPress={() => removeReviewer(row.login)}
                        disabled={actions.isBusy({ kind: 'reviewer', login: row.login })}
                        hitSlop={8}
                        accessibilityRole="button"
                        accessibilityLabel={t(
                          'pullRequest.reviewersSection.removeReviewer',
                          'Remove {{login}}',
                          { login: row.login }
                        )}
                        style={({ pressed }) => pressed && pressedStyle}
                      >
                        {actions.isBusy({ kind: 'reviewer', login: row.login }) ? (
                          <ActivityIndicator size="small" color={colors.textMuted} />
                        ) : (
                          <X size={16} color={colors.textMuted} strokeWidth={2.2} />
                        )}
                      </Pressable>
                    </ReadFirst>
                  ) : null
                }
              />
            ))}
          </ListGroup>
        )}
        {actions.error ? <Text style={sheetStyles.error}>{actions.error}</Text> : null}
      </View>
    </View>
  )
}
