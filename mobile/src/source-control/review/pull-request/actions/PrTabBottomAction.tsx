import type { ReactNode } from 'react'
import { StyleSheet } from 'react-native'
import { GitMerge, GitPullRequest, Sparkles, type LucideIcon } from 'lucide-react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { resolveGitHubPRMergeMethods } from '../../../../../../src/shared/github/pull-requests/merge/pull-request-merge-methods'
import { resolveGitHubPRMergeState } from '../../../../../../src/shared/github/pull-requests/merge/pull-request-merge-state'
import { MOBILE_GITHUB_MARK_PR_READY_RUNTIME_CAPABILITY } from '../../../../../../src/shared/source-control/runtime/source-control-runtime-capabilities'
import { useRouteCapability } from '../../../../worktree/execution-hosts/use-workspace-client'
import { buildResolveConflictsPrompt } from '../../agent-launch/pr-ai-triage-prompt'
import { useMobileLaunchAgentLabel } from '../../../../session/agent-launch/use-mobile-launch-agent-label'
import { useHostProtocolGates } from '../../../../components/host-connection/host-protocol-gates-context'
import { AgentLaunchNotice } from '../../../../agents/presentation/AgentLaunchNotice'
import { presentPrMerge } from './pr-actions-state'
import type { MobilePrTab } from '../use-mobile-pr-tab'
import { View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { Button } from '../../../../ui/components/Button'
import { Icon } from '../../../../ui/icon'
import { textStyles } from '../../../../ui/theme/tokens'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'

type Tone = 'primary' | 'merge' | 'secondary'

// Paper's bottom toolbar: top hairline, 8 above the action and 8 under it, above the home indicator.
function Footer({ bottomInset, children }: { bottomInset: number; children: ReactNode }) {
  return (
    <View className="gap-2 bg-background px-4 pt-2" style={{ paddingBottom: bottomInset + 8 }}>
      <View
        pointerEvents="none"
        className="absolute top-0 right-0 left-0 bg-separator"
        style={{ height: StyleSheet.hairlineWidth }}
      />
      {children}
    </View>
  )
}

// The diff-review dock's bottom action; in the hub the next-step bar is the one bottom action instead.
export function PrTabBottomAction({ tab, bottomInset }: { tab: MobilePrTab; bottomInset: number }) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const { state, actions } = tab
  const canMarkReady = useRouteCapability(MOBILE_GITHUB_MARK_PR_READY_RUNTIME_CAPABILITY)
  const conflicting =
    state.kind === 'ready' && resolveGitHubPRMergeState(state.data.pr).kind === 'conflicts'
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
      <Footer bottomInset={bottomInset}>
        <ActionButton
          tone="primary"
          icon={GitPullRequest}
          label={t('pullRequest.tab.createPullRequest', 'Create pull request')}
          onPress={tab.openCreatePrSheet}
          disabled={!tab.client || !tab.gitBranch}
        />
      </Footer>
    )
  }
  if (state.kind !== 'ready') {
    return null
  }
  const pr = state.data.pr
  const prState = actions.resolveState(pr.state)
  // Menu mutations (reopen, unlink, ready) report here whatever state the PR is left in.
  const error = actions.error ?? tab.unlinkError
  const errorLine = error ? (
    <Text variant="footnote" tone="danger">
      {error}
    </Text>
  ) : null
  if (prState === 'merged') {
    return (
      <Footer bottomInset={bottomInset}>
        {errorLine}
        <View className="h-13 flex-row items-center justify-center gap-1.5">
          <Icon icon={GitMerge} size={16} color={colors.successText} />
          <Text variant="subhead" tone="muted">
            {pr.baseRefName
              ? t('pullRequest.tab.mergedInto', 'Merged into {{base}}', { base: pr.baseRefName })
              : t('pullRequest.tab.merged', 'Merged')}
          </Text>
        </View>
      </Footer>
    )
  }
  if (prState === 'closed') {
    return errorLine ? <Footer bottomInset={bottomInset}>{errorLine}</Footer> : null
  }
  if (prState === 'draft') {
    return canMarkReady || errorLine ? (
      <Footer bottomInset={bottomInset}>
        {errorLine}
        {canMarkReady ? (
          <ActionButton
            tone="secondary"
            label={t('pullRequest.prActionsSection.markReadyButton', 'Ready for review')}
            onPress={actions.markReadyForReview}
            busy={actions.isBusy({ kind: 'state' })}
          />
        ) : null}
      </Footer>
    ) : null
  }

  const autoMerge = actions.resolveAutoMerge(pr.autoMergeEnabled ?? false)
  const effective = { ...pr, state: prState, autoMergeEnabled: autoMerge }
  const { defaultMethod } = resolveGitHubPRMergeMethods(pr.mergeMethodSettings ?? null)
  const merge = presentPrMerge(effective, defaultMethod, t)
  const decision = resolveGitHubPRMergeState(effective)
  const autoMergeBusy = actions.isBusy({ kind: 'autoMerge' })
  // The dock has no bar, so conflicts get the bar's own fix here, named by the button rather than a reason line.
  if (decision.kind === 'conflicts') {
    const notice = tab.triage.noticeFor('resolve-conflicts')
    return (
      <Footer bottomInset={bottomInset}>
        {errorLine}
        <AgentLaunchNotice
          availability={tab.triage.availability}
          success={notice.success}
          error={notice.error}
          hostUpdate={notice.hostUpdate}
          warning={notice.warning}
          undeliveredPrompt={notice.undeliveredPrompt}
          opens={notice.opens}
          // AgentLaunchNotice takes a text style: footnote in danger-text.
          errorStyle={{ ...textStyles.footnote, color: colors.dangerText }}
        />
        <ActionButton
          tone="primary"
          icon={Sparkles}
          label={t('sourceControl.nextStep.resolveWithAgent', 'Resolve with {{agent}}', {
            agent: agent ?? t('sourceControl.nextStep.genericAgent', 'AI')
          })}
          onPress={() =>
            void tab.triage.launch('resolve-conflicts', () =>
              buildResolveConflictsPrompt({
                prNumber: pr.number,
                baseRef: pr.conflictSummary?.baseRef ?? pr.baseRefName ?? null,
                files: pr.conflictSummary?.files ?? [],
                worktreeId: tab.worktreeId
              })
            )
          }
          busy={tab.triage.isBusy('resolve-conflicts')}
          disabled={tab.triage.availability !== 'available'}
        />
      </Footer>
    )
  }
  const reason = merge.hint ? (
    <Text variant="footnote" tone="muted" className="text-center">
      <Text variant="footnote" weight="semibold">
        {t('pullRequest.tab.cantMergeYet', 'Can’t merge yet:')}
      </Text>{' '}
      {merge.hint}
    </Text>
  ) : null

  let action
  if (merge.enabled) {
    action = (
      <ActionButton
        tone="merge"
        icon={GitMerge}
        label={merge.label}
        onPress={tab.openMergeSheet}
        busy={actions.isBusy({ kind: 'merge' })}
      />
    )
  } else if (decision.autoMergeAction === 'disable_auto_merge') {
    action = (
      <View className="flex-row gap-2">
        <ActionButton
          tone="secondary"
          icon={GitMerge}
          label={t('pullRequest.tab.willMergeWhenReady', 'Will merge when ready')}
          disabled
          grow
        />
        <ActionButton
          tone="secondary"
          label={t('common.cancel', 'Cancel')}
          onPress={() => actions.setAutoMerge(false)}
          busy={autoMergeBusy}
        />
      </View>
    )
  } else if (decision.autoMergeAction !== null && merge.showAutoMerge) {
    action = (
      <ActionButton
        tone="secondary"
        icon={GitMerge}
        label={t('pullRequest.tab.mergeWhenReady', 'Merge when ready')}
        onPress={() => actions.setAutoMerge(true, defaultMethod)}
        busy={autoMergeBusy}
      />
    )
  } else {
    action = <ActionButton tone="secondary" icon={GitMerge} label={merge.label} disabled />
  }
  return (
    <Footer bottomInset={bottomInset}>
      {errorLine ?? reason}
      {action}
    </Footer>
  )
}

function ActionButton({
  tone,
  icon,
  label,
  onPress,
  disabled = false,
  busy = false,
  grow = false
}: {
  tone: Tone
  icon?: LucideIcon
  label: string
  onPress?: () => void
  disabled?: boolean
  busy?: boolean
  /** Takes the row's spare width next to a compact Cancel. */
  grow?: boolean
}) {
  // Merge is the one primary like any next step; Paper's primary is monochrome.
  return (
    <Button
      label={label}
      icon={icon}
      size="lg"
      variant={tone === 'secondary' ? 'secondary' : 'primary'}
      onPress={onPress ?? noop}
      loading={busy}
      disabled={disabled || !onPress}
      className={grow ? 'flex-1' : undefined}
    />
  )
}

function noop(): void {}
