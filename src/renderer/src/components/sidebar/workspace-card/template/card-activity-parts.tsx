import { WorktreeCardTaskGroupsToggle } from '../task-groups/WorktreeCardTaskGroupsToggle'
import { WorktreeCardNewConversationButton } from '../task-groups/WorktreeCardNewConversationButton'
import React, { Suspense } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import type { WorktreeCardController } from '../controller/use-worktree-card-controller'
import WorktreeCardAgents from '../activity/WorktreeCardAgents'
import { WorktreeCardAgentMarkStack } from '../activity/WorktreeCardAgentMarkStack'
import { WorktreeCardLineAgents } from '../activity/worktree-card-line-agents'
import { WorktreeCardLineAgentMore } from '../activity/worktree-card-line-agent-more'
import {
  renderWorktreeCardIndicators,
  WorktreeCardIdentityHover,
  WorktreeCardMetaDetailsHover
} from '../details/worktree-card-details-items'
import {
  WorktreeCardDeleteFailed,
  WorktreeCardRemoteBranchConflict
} from '../metadata/worktree-card-meta-items'
import { WorktreeCardStatusLane } from '../surface/worktree-card-status-lane'
import { WorktreeLineageToggle } from '../identity/WorktreeLineageToggle'
import { cardElement } from './card-template-compiler'

const LinearAgentSkillSetupPrompt = lazy(() =>
  import('../../../skills/setup/LinearAgentSkillSetupPrompt').then((module) => ({
    default: module.LinearAgentSkillSetupPrompt
  }))
)

type Card = WorktreeCardController
const part = cardElement<Card>

function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** Wraps one layout element (its hover trigger) in the workspace details hover card. */
function detailsHover(
  props: Readonly<Record<string, unknown>>,
  children: React.ReactNode[],
  card: Card
): React.ReactNode {
  const child = children.find(
    (node): node is React.ReactElement<React.RefAttributes<HTMLElement>> =>
      React.isValidElement(node)
  )
  if (!child) {
    return null
  }
  return (
    <WorktreeCardIdentityHover
      card={card}
      branchName={optionalText(props.branchName)}
      workspaceTitle={optionalText(props.workspaceTitle)}
      closed={props.closed === true}
    >
      {child}
    </WorktreeCardIdentityHover>
  )
}

export const CARD_ACTIVITY_PARTS = {
  TaskGroupsToggle: part([], (_props, _children, card) => (
    <WorktreeCardTaskGroupsToggle
      worktreeId={card.worktree.id}
      executionHostId={card.worktree.hostId}
    />
  )),
  NewConversation: part([], (_props, _children, card) => (
    <WorktreeCardNewConversationButton
      worktreeId={card.worktree.id}
      executionHostId={card.worktree.hostId}
    />
  )),
  StatusLane: part(['unreadAction'], (props, _children, card) => (
    <WorktreeCardStatusLane card={card} showUnreadAction={props.unreadAction === true} />
  )),
  Agents: part(['tight'], (props, _children, card) => (
    <WorktreeCardAgents
      worktreeId={card.worktree.id}
      executionHostId={card.worktree.hostId}
      newCardStyle={card.newCardStyleV2}
      // Why: counterbalance the card stack gap so agents right after the title read as one group.
      className={props.tight === true ? '-mt-1' : 'mt-0'}
    />
  )),
  AgentMarkStack: part(['hasHoverDetails'], (props, _children, card) => (
    <WorktreeCardAgentMarkStack
      worktreeId={card.worktree.id}
      executionHostId={card.worktree.hostId}
      agents={card.inlineAgentRows}
      onHoverOpenChange={card.detailsHoverControl.handleHoverOpenChange}
      hasHoverDetails={props.hasHoverDetails === true}
    />
  )),
  LineAgents: part([], (_props, _children, card) => (
    <WorktreeCardLineAgents worktreeId={card.worktree.id} />
  )),
  LineAgentMore: part([], (_props, _children, card) => (
    <WorktreeCardLineAgentMore worktreeId={card.worktree.id} />
  )),
  RemoteBranchConflict: part([], (_props, _children, { remoteBranchConflict }) =>
    remoteBranchConflict ? (
      <WorktreeCardRemoteBranchConflict
        remote={remoteBranchConflict.remote}
        branchName={remoteBranchConflict.branchName}
      />
    ) : null
  ),
  DeleteFailed: part([], (_props, _children, { worktree }) =>
    worktree.removalError ? <WorktreeCardDeleteFailed error={worktree.removalError} /> : null
  ),
  LinearSetupPrompt: part([], (_props, _children, { repo, settings }) => (
    <Suspense fallback={null}>
      <LinearAgentSkillSetupPrompt
        linked
        remote={Boolean(repo?.connectionId || settings?.activeRuntimeEnvironmentId?.trim())}
        surface="modal"
        settings={settings}
      />
    </Suspense>
  )),
  ChildToggle: part(['inline', 'hasHoverDetails'], (props, _children, card) => (
    <WorktreeLineageToggle
      childWorktreeIds={card.lineageChildWorktreeIds}
      collapsed={card.lineageCollapsed}
      ariaLabel={card.lineageChildAriaLabel}
      label={card.childWorkspaceShortLabel}
      count={card.lineageChildCount}
      inline={props.inline === true}
      card={card}
      hasHoverDetails={props.hasHoverDetails === true}
      onToggle={card.onLineageToggle}
    />
  )),
  Indicators: part(['hover', 'hasHoverDetails'], (props, _children, card) => {
    const content = renderWorktreeCardIndicators(card, props.hasHoverDetails === true)
    return content && props.hover === 'meta' ? (
      <WorktreeCardMetaDetailsHover card={card}>{content}</WorktreeCardMetaDetailsHover>
    ) : (
      content
    )
  }),
  DetailsHover: part(['branchName', 'workspaceTitle', 'closed'], detailsHover)
}
