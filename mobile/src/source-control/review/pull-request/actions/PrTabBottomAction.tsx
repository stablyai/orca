import { Text, View } from 'react-native'
import { GitMerge, GitPullRequest, Sparkles, type LucideIcon } from 'lucide-react-native'
import { ReadFirst } from '../../../../components/bottom-drawer/ReadFirst'
import { usePressOnce } from '../../../../components/bottom-drawer/second-tap-guard'
import { SheetPrimaryButton } from '../../../../components/sheets/SheetPrimaryButton'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import { spacing } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { resolveGitHubPRMergeMethods } from '#shared/github/pull-requests/merge/pull-request-merge-methods'
import { resolveGitHubPRMergeState } from '#shared/github/pull-requests/merge/pull-request-merge-state'
import { resolveGitLabMRMergeState } from '#shared/gitlab/gitlab-mr-merge-state'
import {
  GITLAB_READY_FOR_REVIEW_RUNTIME_CAPABILITY,
  MOBILE_GITHUB_MARK_PR_READY_RUNTIME_CAPABILITY
} from '#shared/source-control/runtime/source-control-runtime-capabilities'
import { useRouteCapability } from '../../../../worktree/execution-hosts/use-workspace-client'
import { buildResolveConflictsPrompt } from '../../agent-launch/pr-ai-triage-prompt'
import { useMobileLaunchAgentLabel } from '../../../../session/agent-launch/use-mobile-launch-agent-label'
import { useHostProtocolGates } from '../../../../components/host-connection/host-protocol-gates-context'
import { AgentLaunchNotice } from '../../../../agents/presentation/AgentLaunchNotice'
import { presentPrMerge } from './pr-actions-state'
import type { MobilePrTab } from '../use-mobile-pr-tab'
import { prTabStylesSheet } from '../pr-tab-styles'
import { useThemedStyles } from '../../../../theme/themed-styles'

type Tone = 'primary' | 'merge' | 'secondary'

// The diff-review dock's bottom action; in the hub the next-step bar is the one bottom action instead.
export function PrTabBottomAction({ tab, bottomInset }: { tab: MobilePrTab; bottomInset: number }) {
  const styles = useThemedStyles(prTabStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { state, actions } = tab
  const isGitLab =
    state.kind === 'ready' ? state.data.provider === 'gitlab' : tab.provider === 'gitlab'
  const canMarkGitHubReady = useRouteCapability(MOBILE_GITHUB_MARK_PR_READY_RUNTIME_CAPABILITY)
  const canMarkGitLabReady = useRouteCapability(GITLAB_READY_FOR_REVIEW_RUNTIME_CAPABILITY)
  const canMarkReady = isGitLab ? canMarkGitLabReady : canMarkGitHubReady
  const footerStyle = [styles.footer, { paddingBottom: Math.max(bottomInset, spacing.md) }]
  const conflicting =
    state.kind === 'ready' &&
    (isGitLab
      ? resolveGitLabMRMergeState({
          state: state.data.pr.state,
          status: state.data.pr.checksStatus,
          mergeable: state.data.pr.mergeable,
          mergeStateStatus: state.data.pr.mergeStateStatus
        }).kind === 'conflicts'
      : resolveGitHubPRMergeState(state.data.pr).kind === 'conflicts')
  const { hostCapabilities } = useHostProtocolGates()
  const agent = useMobileLaunchAgentLabel({
    client: tab.client,
    worktreeId: tab.worktreeId,
    hostCapabilities,
    actionId: 'resolveConflicts',
    enabled: conflicting
  })

  if (state.kind === 'none') {
    return (
      <View style={footerStyle}>
        <ActionButton
          id="create"
          tone="primary"
          icon={GitPullRequest}
          label={
            isGitLab
              ? t('pullRequest.tab.createMergeRequest', 'Create merge request')
              : t('pullRequest.tab.createPullRequest', 'Create pull request')
          }
          onPress={tab.openCreatePrSheet}
          disabled={!tab.client || !tab.gitBranch}
        />
      </View>
    )
  }
  if (state.kind !== 'ready') {
    return null
  }
  const pr = state.data.pr
  const prState = actions.resolveState(pr.state)
  // Menu mutations (reopen, unlink, ready) report here whatever state the PR is left in.
  const error = actions.error ?? tab.unlinkError
  const errorLine = error ? <Text style={styles.errorText}>{error}</Text> : null
  if (prState === 'merged') {
    return (
      <View style={footerStyle}>
        {errorLine}
        <View style={styles.mergedNote}>
          <GitMerge size={16} color={colors.statusPurple} strokeWidth={2.2} />
          <Text style={styles.reason}>
            {pr.baseRefName
              ? t('pullRequest.tab.mergedInto', 'Merged into {{base}}', { base: pr.baseRefName })
              : t('pullRequest.tab.merged', 'Merged')}
          </Text>
        </View>
      </View>
    )
  }
  if (prState === 'closed') {
    return errorLine ? <View style={footerStyle}>{errorLine}</View> : null
  }
  if (prState === 'draft') {
    return canMarkReady || errorLine ? (
      <ReadFirst style={footerStyle}>
        {errorLine}
        {canMarkReady ? (
          <ActionButton
            id={`ready:${pr.number}`}
            tone="secondary"
            label={t('pullRequest.prActionsSection.markReadyButton', 'Ready for review')}
            onPress={actions.markReadyForReview}
            busy={actions.isBusy({ kind: 'state' })}
          />
        ) : null}
      </ReadFirst>
    ) : null
  }

  const autoMerge = actions.resolveAutoMerge(pr.autoMergeEnabled ?? false)
  const effective = { ...pr, state: prState, autoMergeEnabled: autoMerge }
  const { defaultMethod } = resolveGitHubPRMergeMethods(pr.mergeMethodSettings ?? null)
  const merge = presentPrMerge(effective, defaultMethod, t, isGitLab ? 'gitlab' : 'github')
  const githubDecision = isGitLab ? null : resolveGitHubPRMergeState(effective)
  const isConflict = isGitLab
    ? resolveGitLabMRMergeState({
        state: effective.state,
        status: effective.checksStatus,
        mergeable: effective.mergeable,
        mergeStateStatus: effective.mergeStateStatus
      }).kind === 'conflicts'
    : githubDecision?.kind === 'conflicts'
  const autoMergeBusy = actions.isBusy({ kind: 'autoMerge' })
  // The dock has no bar, so conflicts get the bar's own fix here, named by the button rather than a reason line.
  if (isConflict) {
    const notice = tab.triage.noticeFor('resolve-conflicts')
    return (
      <View style={footerStyle}>
        {errorLine}
        <AgentLaunchNotice
          availability={tab.triage.availability}
          success={notice.success}
          error={notice.error}
          hostUpdate={notice.hostUpdate}
          warning={notice.warning}
          undeliveredPrompt={notice.undeliveredPrompt}
          opens={notice.opens}
          errorStyle={styles.errorText}
        />
        <ActionButton
          id={`resolveConflicts:${pr.number}`}
          tone="primary"
          icon={Sparkles}
          label={t('sourceControl.nextStep.resolveWithAgent', 'Resolve with {{agent}}', {
            agent: agent ?? t('sourceControl.nextStep.genericAgent', 'AI')
          })}
          onPress={() =>
            void tab.triage.launch('resolve-conflicts', () =>
              buildResolveConflictsPrompt({
                prNumber: pr.number,
                provider: isGitLab ? 'gitlab' : 'github',
                baseRef: pr.conflictSummary?.baseRef ?? pr.baseRefName ?? null,
                baseRemote: pr.conflictSummary?.baseRemote,
                files: pr.conflictSummary?.files ?? [],
                worktreeId: tab.worktreeId
              })
            )
          }
          busy={tab.triage.isBusy('resolve-conflicts')}
          disabled={tab.triage.availability !== 'available'}
        />
      </View>
    )
  }
  const reason = merge.hint ? (
    <Text style={styles.reason}>
      <Text style={styles.reasonStrong}>
        {t('pullRequest.tab.cantMergeYet', 'Can’t merge yet:')}
      </Text>{' '}
      {merge.hint}
    </Text>
  ) : null

  let action
  if (merge.enabled) {
    action = (
      <ActionButton
        id={`merge:${pr.number}:${defaultMethod}`}
        tone="merge"
        icon={GitMerge}
        label={merge.label}
        onPress={tab.openMergeSheet}
        busy={actions.isBusy({ kind: 'merge' })}
      />
    )
  } else if (githubDecision?.autoMergeAction === 'disable_auto_merge') {
    action = (
      <View style={styles.actionRow}>
        <ActionButton
          id="willMerge"
          tone="secondary"
          icon={GitMerge}
          label={t('pullRequest.tab.willMergeWhenReady', 'Will merge when ready')}
          disabled
          grow
        />
        <ActionButton
          id={`cancelAutoMerge:${pr.number}`}
          tone="secondary"
          label={t('common.cancel', 'Cancel')}
          onPress={() => actions.setAutoMerge(false)}
          busy={autoMergeBusy}
        />
      </View>
    )
  } else if (githubDecision && githubDecision.autoMergeAction !== null && merge.showAutoMerge) {
    action = (
      <ActionButton
        id={`mergeWhenReady:${pr.number}:${defaultMethod}`}
        tone="secondary"
        icon={GitMerge}
        label={t('pullRequest.tab.mergeWhenReady', 'Merge when ready')}
        onPress={() => actions.setAutoMerge(true, defaultMethod)}
        busy={autoMergeBusy}
      />
    )
  } else {
    action = (
      <ActionButton id="blocked" tone="secondary" icon={GitMerge} label={merge.label} disabled />
    )
  }
  return (
    <ReadFirst style={footerStyle}>
      {errorLine ?? reason}
      {action}
    </ReadFirst>
  )
}

function ActionButton({
  id,
  tone,
  icon: Icon,
  label,
  onPress,
  disabled = false,
  busy = false,
  grow = false
}: {
  /** What a press does and to which pull request, whatever its label says. */
  id: string
  tone: Tone
  icon?: LucideIcon
  label: string
  onPress?: () => void
  disabled?: boolean
  busy?: boolean
  /** Takes the row's spare width next to a compact Cancel. */
  grow?: boolean
}) {
  const styles = useThemedStyles(prTabStylesSheet)
  const colors = useMobileColors()
  // Merge when ready takes the place of Ready for review. Keyed too, so a key held on the one can't press the other.
  const press = usePressOnce(id)(onPress ?? noop)
  if (tone !== 'secondary') {
    return (
      <SheetPrimaryButton
        key={id}
        tone={tone === 'merge' ? 'merge' : 'default'}
        icon={Icon}
        label={label}
        onPress={press}
        busy={busy}
        disabled={disabled || !onPress}
      />
    )
  }
  return (
    <MobilePendingButton
      key={id}
      label={label}
      icon={Icon ? <Icon size={17} color={colors.textPrimary} strokeWidth={2.2} /> : undefined}
      style={[styles.actionSecondary, grow && styles.actionGrow]}
      labelStyle={styles.actionLabel}
      spinnerColor={colors.textPrimary}
      pending={busy}
      disabled={disabled || !onPress}
      onPress={press}
    />
  )
}

function noop(): void {}
