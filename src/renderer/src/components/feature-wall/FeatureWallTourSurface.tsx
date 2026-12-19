import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { JSX, ReactNode } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  DEFAULT_FEATURE_WALL_WORKFLOW_ID,
  FEATURE_WALL_WORKFLOWS,
  getFeatureWallMediaTile,
  type FeatureWallWorkflow,
  type FeatureWallWorkflowId
} from '../../../../shared/feature-education/explore/feature-wall-workflows'
import { getAgentsSteps } from '../../../../shared/feature-education/explore/agents-orchestration-steps'
import type { AgentsStepId } from '../../../../shared/feature-education/explore/agents-orchestration-steps'
import { getWorkbenchSteps } from '../../../../shared/feature-education/explore/workbench-steps'
import type { WorkbenchStepId } from '../../../../shared/feature-education/explore/workbench-steps'
import { getReviewSteps } from '../../../../shared/feature-education/explore/review-steps'
import type { ReviewStepId } from '../../../../shared/feature-education/explore/review-steps'
import type { FeatureWallOpenSourceTelemetry } from '../../../../shared/telemetry/schemas/telemetry-property-schemas'
import type { FeatureWallTourDepthSummary } from '../../../../shared/feature-education/explore/feature-wall-tour-depth'
import { track } from '@/diagnostics/telemetry/telemetry'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useFeatureWallTourSkills } from './tour/use-feature-wall-tour-skills'
import { useActiveProjectSkillRuntime } from '@/hooks/skills/runtime/useActiveProjectSkillRuntime'
import { usePrefersReducedMotion } from '../../hooks/theme/usePrefersReducedMotion'
import { toFeatureWallAssetUrl, useFeatureWallAssetBaseUrl } from './tour/feature-wall-assets'
import { useFeatureWallTaskSourcePresentation } from './setup/integrations/use-feature-wall-task-source-presentation'
import { useFeatureWallCompletion } from './completion/use-feature-wall-completion'
import { useFeatureWallTourTelemetry } from './tour/use-feature-wall-tour-telemetry'
import { FeatureWallContinueButton } from './tour/FeatureWallContinueButton'
import { FeatureWallTourPanel } from './tour/FeatureWallTourPanel'
import {
  getFeatureWallActiveStepCopy,
  tourContinueLabel
} from './tour/feature-wall-active-step-copy'
import { getScreenSubmitModifierLabel } from '@/lib/keyboard/screen-submit-shortcut'
import { useFeatureWallTourKeyboardShortcut } from './tour/use-feature-wall-tour-keyboard-shortcut'
import { useFeatureWallTourRailKeydown } from './tour/use-feature-wall-tour-rail-keydown'
import { appStoreActions } from '@/store/actions'

type FeatureWallTourSurfaceProps = {
  isOpen: boolean
  source: FeatureWallOpenSourceTelemetry
  onDone: (markSuccessfulExit?: () => void) => boolean | void | Promise<boolean | void>
  className?: string
  panelClassName?: string
  doneLabel?: string
  footerText?: string | null
  enableKeyboardShortcut?: boolean
  compactRail?: boolean
  detachedFooter?: boolean
  leadingFooterContent?: ReactNode
  onTourDepthSummaryChange?: (summary: FeatureWallTourDepthSummary) => void
}

export function FeatureWallTourSurface({
  isOpen,
  source,
  onDone,
  className,
  panelClassName,
  doneLabel: doneLabelOverride,
  footerText: footerTextOverride,
  enableKeyboardShortcut = true,
  compactRail = false,
  detachedFooter = false,
  leadingFooterContent,
  onTourDepthSummaryChange
}: FeatureWallTourSurfaceProps): JSX.Element | null {
  const t = useTranslate()
  const doneLabel =
    doneLabelOverride ?? t('auto.components.feature.wall.FeatureWallTourSurface.done', 'Done')
  // An explicit null hides the footer, so only an omitted prop falls back.
  const footerText =
    footerTextOverride === undefined
      ? t(
          'auto.components.feature.wall.FeatureWallTourSurface.reopenHint',
          'Reopen any time from Help > Explore Quibo.'
        )
      : footerTextOverride
  const settings = useAppStoreKey('settings')
  const updateSettings = appStoreActions.updateSettings
  const activeSkillRuntime = useActiveProjectSkillRuntime()
  const assetBaseUrl = useFeatureWallAssetBaseUrl(isOpen)
  const prefersReducedMotion = usePrefersReducedMotion()
  const reactId = useId()
  const previewPanelId = `${reactId}-feature-wall-preview-panel`
  const [selectedId, setSelectedId] = useState<FeatureWallWorkflowId>(
    DEFAULT_FEATURE_WALL_WORKFLOW_ID
  )
  const railRefs = useRef<(HTMLButtonElement | null)[]>([])

  const selectedIndex = useMemo(
    () =>
      Math.max(
        0,
        FEATURE_WALL_WORKFLOWS.findIndex((w) => w.id === selectedId)
      ),
    [selectedId]
  )
  const selected = FEATURE_WALL_WORKFLOWS[selectedIndex]
  const taskSourcePresentation = useFeatureWallTaskSourcePresentation(isOpen, selected)
  const agentsSteps = useMemo(() => getAgentsSteps(), [])
  const workbenchSteps = useMemo(() => getWorkbenchSteps(), [])
  const reviewSteps = useMemo(() => getReviewSteps(), [])
  const [agentsStepId, setAgentsStepId] = useState<AgentsStepId>(
    () => agentsSteps[0]?.id ?? 'statuses'
  )
  const [workbenchStepId, setWorkbenchStepId] = useState<WorkbenchStepId>(
    () => workbenchSteps[0]?.id ?? 'terminal'
  )
  const [reviewStepId, setReviewStepId] = useState<ReviewStepId>(
    () => reviewSteps[0]?.id ?? 'notes'
  )
  const [previousOpen, setPreviousOpen] = useState(isOpen)
  if (isOpen !== previousOpen) {
    setPreviousOpen(isOpen)
    if (!isOpen) {
      setSelectedId(DEFAULT_FEATURE_WALL_WORKFLOW_ID)
      setAgentsStepId(agentsSteps[0]?.id ?? 'statuses')
      setWorkbenchStepId(workbenchSteps[0]?.id ?? 'terminal')
      setReviewStepId(reviewSteps[0]?.id ?? 'notes')
    }
  }
  // Read skills in the completion owner instead of reporting upward from child passive effects.
  const { orchestrationSkill, browserUseSkill } = useFeatureWallTourSkills(
    isOpen,
    activeSkillRuntime.discoveryTarget
  )
  const completion = useFeatureWallCompletion(
    isOpen,
    taskSourcePresentation.hasConnectedTaskSource,
    taskSourcePresentation.isCheckingTaskSources,
    orchestrationSkill.installed,
    browserUseSkill.installed,
    { onTourDepthSummaryChange }
  )
  const { markExitAction } = useFeatureWallTourTelemetry({
    isOpen,
    source,
    getDepthSummary: completion.getTourDepthSummary
  })
  const {
    markWorkflowVisited,
    markAgentStepVisited,
    markWorkbenchStepVisited,
    markReviewStepVisited
  } = completion
  const markWorkflowVisitedRef = useRef(markWorkflowVisited)
  markWorkflowVisitedRef.current = markWorkflowVisited

  const agentsActiveStep =
    selected.id === 'agents-orchestration'
      ? (agentsSteps.find((s) => s.id === agentsStepId) ?? agentsSteps[0] ?? null)
      : null
  const workbenchActiveStep =
    selected.id === 'workbench'
      ? (workbenchSteps.find((s) => s.id === workbenchStepId) ?? workbenchSteps[0] ?? null)
      : null
  const reviewActiveStep =
    selected.id === 'review'
      ? (reviewSteps.find((s) => s.id === reviewStepId) ?? reviewSteps[0] ?? null)
      : null
  const primaryTile = getFeatureWallMediaTile(selected.primaryTileId)
  const posterUrl = primaryTile ? toFeatureWallAssetUrl(assetBaseUrl, primaryTile.posterPath) : null
  const gifUrl = primaryTile ? toFeatureWallAssetUrl(assetBaseUrl, primaryTile.gifPath) : null
  const activeStepCopy = getFeatureWallActiveStepCopy(
    agentsActiveStep,
    workbenchActiveStep,
    reviewActiveStep
  )

  useEffect(() => {
    if (isOpen) {
      markWorkflowVisitedRef.current(DEFAULT_FEATURE_WALL_WORKFLOW_ID)
      track('feature_wall_group_selected', {
        group_id: DEFAULT_FEATURE_WALL_WORKFLOW_ID,
        source
      })
      const defaultTile = getFeatureWallMediaTile(FEATURE_WALL_WORKFLOWS[0].primaryTileId)
      if (defaultTile) {
        track('feature_wall_feature_selected', {
          group_id: DEFAULT_FEATURE_WALL_WORKFLOW_ID,
          tile_id: defaultTile.id,
          source
        })
        // Preserve legacy analytics until dashboards migrate to feature_selected.
        track('feature_wall_tile_focused', { tile_id: defaultTile.id })
      }
    }
  }, [isOpen, source])

  const handleSelect = useCallback(
    (workflow: FeatureWallWorkflow): void => {
      markWorkflowVisited(workflow.id)
      if (workflow.id === selectedId) {
        return
      }
      setSelectedId(workflow.id)
      if (workflow.id === 'agents-orchestration') {
        const nextStepId = agentsSteps[0]?.id ?? 'statuses'
        markAgentStepVisited(nextStepId)
        setAgentsStepId(nextStepId)
      } else if (workflow.id === 'workbench') {
        const nextStepId = workbenchSteps[0]?.id ?? 'terminal'
        markWorkbenchStepVisited(nextStepId)
        setWorkbenchStepId(nextStepId)
      } else if (workflow.id === 'review') {
        const nextStepId = reviewSteps[0]?.id ?? 'notes'
        markReviewStepVisited(nextStepId)
        setReviewStepId(nextStepId)
      }
      track('feature_wall_group_selected', { group_id: workflow.id, source })
      const tile = getFeatureWallMediaTile(workflow.primaryTileId)
      if (tile) {
        track('feature_wall_feature_selected', {
          group_id: workflow.id,
          tile_id: tile.id,
          source
        })
        track('feature_wall_tile_focused', { tile_id: tile.id })
      }
    },
    [
      agentsSteps,
      markAgentStepVisited,
      markReviewStepVisited,
      markWorkbenchStepVisited,
      markWorkflowVisited,
      reviewSteps,
      selectedId,
      source,
      workbenchSteps
    ]
  )

  const handleSelectAgentsStep = useCallback(
    (id: AgentsStepId): void => {
      markAgentStepVisited(id)
      setAgentsStepId(id)
    },
    [markAgentStepVisited]
  )

  const handleSelectWorkbenchStep = useCallback(
    (id: WorkbenchStepId): void => {
      markWorkbenchStepVisited(id)
      setWorkbenchStepId(id)
    },
    [markWorkbenchStepVisited]
  )

  const handleSelectReviewStep = useCallback(
    (id: ReviewStepId): void => {
      markReviewStepVisited(id)
      setReviewStepId(id)
    },
    [markReviewStepVisited]
  )

  const handleRailKeyDown = useFeatureWallTourRailKeydown({
    railRefs,
    onSelectWorkflow: handleSelect
  })

  const isLastWorkflow = selectedIndex >= FEATURE_WALL_WORKFLOWS.length - 1
  const agentsStepIndex =
    selected.id === 'agents-orchestration'
      ? agentsSteps.findIndex((step) => step.id === agentsStepId)
      : -1
  const workbenchStepIndex =
    selected.id === 'workbench'
      ? workbenchSteps.findIndex((step) => step.id === workbenchStepId)
      : -1
  const reviewStepIndex =
    selected.id === 'review' ? reviewSteps.findIndex((step) => step.id === reviewStepId) : -1
  const hasNextSubStep =
    (selected.id === 'agents-orchestration' &&
      (agentsStepIndex < 0 ? agentsSteps.length > 0 : agentsStepIndex < agentsSteps.length - 1)) ||
    (selected.id === 'workbench' &&
      (workbenchStepIndex < 0
        ? workbenchSteps.length > 0
        : workbenchStepIndex < workbenchSteps.length - 1)) ||
    (selected.id === 'review' &&
      (reviewStepIndex < 0 ? reviewSteps.length > 0 : reviewStepIndex < reviewSteps.length - 1))
  const continueLabel = tourContinueLabel(isLastWorkflow && !hasNextSubStep, doneLabel, t)
  const handleContinue = useCallback((): void => {
    markWorkflowVisited(selected.id)
    if (selected.id === 'agents-orchestration') {
      markAgentStepVisited(agentsStepId)
      const nextStep = agentsSteps[agentsStepIndex >= 0 ? agentsStepIndex + 1 : 0]
      if (nextStep) {
        markAgentStepVisited(nextStep.id)
        setAgentsStepId(nextStep.id)
        return
      }
    }
    if (selected.id === 'workbench') {
      markWorkbenchStepVisited(workbenchStepId)
      const nextStep = workbenchSteps[workbenchStepIndex >= 0 ? workbenchStepIndex + 1 : 0]
      if (nextStep) {
        markWorkbenchStepVisited(nextStep.id)
        setWorkbenchStepId(nextStep.id)
        return
      }
    }
    if (selected.id === 'review') {
      markReviewStepVisited(reviewStepId)
      const nextStep = reviewSteps[reviewStepIndex >= 0 ? reviewStepIndex + 1 : 0]
      if (nextStep) {
        markReviewStepVisited(nextStep.id)
        setReviewStepId(nextStep.id)
        return
      }
    }
    if (isLastWorkflow) {
      const exitAction = source === 'onboarding' ? 'onboarding_continue' : 'done'
      let markedSuccessfulExit = false
      const markSuccessfulExit = (): void => {
        if (markedSuccessfulExit) {
          return
        }
        markedSuccessfulExit = true
        markExitAction(exitAction)
      }
      const doneResult = onDone(markSuccessfulExit)
      if (doneResult instanceof Promise) {
        void doneResult.then((result) => result !== false && markSuccessfulExit())
      } else if (doneResult !== false) {
        markSuccessfulExit()
      }
      return
    }
    const nextWorkflow = FEATURE_WALL_WORKFLOWS[selectedIndex + 1]
    if (nextWorkflow) {
      handleSelect(nextWorkflow)
      railRefs.current[selectedIndex + 1]?.focus()
    }
  }, [
    agentsStepId,
    agentsStepIndex,
    agentsSteps,
    handleSelect,
    isLastWorkflow,
    markAgentStepVisited,
    markExitAction,
    markReviewStepVisited,
    markWorkbenchStepVisited,
    markWorkflowVisited,
    onDone,
    reviewStepId,
    reviewStepIndex,
    reviewSteps,
    selected.id,
    selectedIndex,
    source,
    workbenchStepId,
    workbenchStepIndex,
    workbenchSteps
  ])

  useFeatureWallTourKeyboardShortcut({
    isOpen,
    enabled: enableKeyboardShortcut,
    onContinue: handleContinue
  })

  if (!isOpen) {
    return null
  }

  const showGif = !prefersReducedMotion && gifUrl !== null
  const previewTitleId = `${reactId}-feature-wall-preview-${selected.id}`
  const continueButton = (
    <FeatureWallContinueButton
      label={continueLabel}
      enableKeyboardShortcut={enableKeyboardShortcut}
      shortcutModifierLabel={getScreenSubmitModifierLabel()}
      onClick={handleContinue}
    />
  )

  return (
    <FeatureWallTourPanel
      className={className}
      panelClassName={panelClassName}
      detachedFooter={detachedFooter}
      compactRail={compactRail}
      previewPanelId={previewPanelId}
      previewTitleId={previewTitleId}
      selected={selected}
      activeStepCopy={activeStepCopy}
      completion={completion}
      railRefs={railRefs}
      onSelectWorkflow={handleSelect}
      onRailKeyDown={handleRailKeyDown}
      agentsSteps={agentsSteps}
      agentsActiveStep={agentsActiveStep}
      onSelectAgentsStep={handleSelectAgentsStep}
      workbenchSteps={workbenchSteps}
      workbenchActiveStep={workbenchActiveStep}
      onSelectWorkbenchStep={handleSelectWorkbenchStep}
      reviewSteps={reviewSteps}
      reviewActiveStep={reviewActiveStep}
      onSelectReviewStep={handleSelectReviewStep}
      posterUrl={posterUrl}
      gifUrl={gifUrl}
      showGif={showGif}
      prefersReducedMotion={prefersReducedMotion}
      source={source}
      orchestrationSkill={orchestrationSkill}
      browserUseSkill={browserUseSkill}
      settings={settings}
      updateSettings={updateSettings}
      footerText={footerText}
      continueButton={continueButton}
      leadingFooterContent={leadingFooterContent}
    />
  )
}
