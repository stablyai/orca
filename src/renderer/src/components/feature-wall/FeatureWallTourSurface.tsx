import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { JSX, ReactNode } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  DEFAULT_FEATURE_WALL_WORKFLOW_ID,
  FEATURE_WALL_WORKFLOWS,
  type FeatureWallWorkflow,
  type FeatureWallWorkflowId
} from '#shared/feature-education/explore/feature-wall-workflows'
import { getAgentsSteps } from '#shared/feature-education/explore/agents-orchestration-steps'
import type { AgentsStepId } from '#shared/feature-education/explore/agents-orchestration-steps'
import { getWorkbenchSteps } from '#shared/feature-education/explore/workbench-steps'
import type { WorkbenchStepId } from '#shared/feature-education/explore/workbench-steps'
import { getReviewSteps } from '#shared/feature-education/explore/review-steps'
import type { ReviewStepId } from '#shared/feature-education/explore/review-steps'
import type { FeatureWallOpenSourceTelemetry } from '#shared/telemetry/schemas/telemetry-property-schemas'
import type { FeatureWallTourDepthSummary } from '#shared/feature-education/explore/feature-wall-tour-depth'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useFeatureWallTourSkills } from './tour/use-feature-wall-tour-skills'
import { useActiveProjectSkillRuntime } from '@/hooks/skills/runtime/useActiveProjectSkillRuntime'
import { usePrefersReducedMotion } from '../../hooks/theme/usePrefersReducedMotion'
import { useFeatureWallTaskSourcePresentation } from './setup/integrations/use-feature-wall-task-source-presentation'
import { useFeatureWallCompletion } from './completion/use-feature-wall-completion'
import { useFeatureWallTourTelemetry } from './tour/use-feature-wall-tour-telemetry'
import {
  activeTourStep,
  nextTourStep,
  useFeatureWallTourSteps
} from './tour/use-feature-wall-tour-steps'
import { trackFeatureWallWorkflowSelected } from './tour/feature-wall-workflow-telemetry'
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

/** Runs onDone and marks the exit once: when it says so itself, or when it ends without refusing. */
function finishTour(onDone: FeatureWallTourSurfaceProps['onDone'], markExit: () => void): void {
  let markedSuccessfulExit = false
  const markSuccessfulExit = (): void => {
    if (markedSuccessfulExit) {
      return
    }
    markedSuccessfulExit = true
    markExit()
  }
  const doneResult = onDone(markSuccessfulExit)
  if (doneResult instanceof Promise) {
    void doneResult.then((result) => result !== false && markSuccessfulExit())
  } else if (doneResult !== false) {
    markSuccessfulExit()
  }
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
          'Reopen any time from Help > Explore Orca.'
        )
      : footerTextOverride
  const settings = useAppStoreKey('settings')
  const updateSettings = appStoreActions.updateSettings
  const activeSkillRuntime = useActiveProjectSkillRuntime()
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
  const {
    steps: agentsSteps,
    firstId: firstAgentsStepId,
    stepId: agentsStepId,
    setStepId: setAgentsStepId
  } = useFeatureWallTourSteps(getAgentsSteps, 'statuses')
  const {
    steps: workbenchSteps,
    firstId: firstWorkbenchStepId,
    stepId: workbenchStepId,
    setStepId: setWorkbenchStepId
  } = useFeatureWallTourSteps(getWorkbenchSteps, 'terminal')
  const {
    steps: reviewSteps,
    firstId: firstReviewStepId,
    stepId: reviewStepId,
    setStepId: setReviewStepId
  } = useFeatureWallTourSteps(getReviewSteps, 'notes')
  const [previousOpen, setPreviousOpen] = useState(isOpen)
  if (isOpen !== previousOpen) {
    setPreviousOpen(isOpen)
    if (!isOpen) {
      setSelectedId(DEFAULT_FEATURE_WALL_WORKFLOW_ID)
      setAgentsStepId(firstAgentsStepId)
      setWorkbenchStepId(firstWorkbenchStepId)
      setReviewStepId(firstReviewStepId)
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

  const inAgents = selected.id === 'agents-orchestration'
  const inWorkbench = selected.id === 'workbench'
  const inReview = selected.id === 'review'
  const agentsActiveStep = inAgents ? activeTourStep(agentsSteps, agentsStepId) : null
  const workbenchActiveStep = inWorkbench ? activeTourStep(workbenchSteps, workbenchStepId) : null
  const reviewActiveStep = inReview ? activeTourStep(reviewSteps, reviewStepId) : null
  const activeStepCopy = getFeatureWallActiveStepCopy(
    agentsActiveStep,
    workbenchActiveStep,
    reviewActiveStep
  )

  useEffect(() => {
    if (isOpen) {
      markWorkflowVisitedRef.current(DEFAULT_FEATURE_WALL_WORKFLOW_ID)
      const { primaryTileId } = FEATURE_WALL_WORKFLOWS[0]
      trackFeatureWallWorkflowSelected(
        { id: DEFAULT_FEATURE_WALL_WORKFLOW_ID, primaryTileId },
        source
      )
    }
  }, [isOpen, source])

  const handleSelectAgentsStep = useCallback(
    (id: AgentsStepId): void => {
      markAgentStepVisited(id)
      setAgentsStepId(id)
    },
    [markAgentStepVisited, setAgentsStepId]
  )

  const handleSelectWorkbenchStep = useCallback(
    (id: WorkbenchStepId): void => {
      markWorkbenchStepVisited(id)
      setWorkbenchStepId(id)
    },
    [markWorkbenchStepVisited, setWorkbenchStepId]
  )

  const handleSelectReviewStep = useCallback(
    (id: ReviewStepId): void => {
      markReviewStepVisited(id)
      setReviewStepId(id)
    },
    [markReviewStepVisited, setReviewStepId]
  )

  const handleSelect = useCallback(
    (workflow: FeatureWallWorkflow): void => {
      markWorkflowVisited(workflow.id)
      if (workflow.id === selectedId) {
        return
      }
      setSelectedId(workflow.id)
      if (workflow.id === 'agents-orchestration') {
        handleSelectAgentsStep(firstAgentsStepId)
      } else if (workflow.id === 'workbench') {
        handleSelectWorkbenchStep(firstWorkbenchStepId)
      } else if (workflow.id === 'review') {
        handleSelectReviewStep(firstReviewStepId)
      }
      trackFeatureWallWorkflowSelected(workflow, source)
    },
    [
      firstAgentsStepId,
      firstReviewStepId,
      firstWorkbenchStepId,
      handleSelectAgentsStep,
      handleSelectReviewStep,
      handleSelectWorkbenchStep,
      markWorkflowVisited,
      selectedId,
      source
    ]
  )

  const handleRailKeyDown = useFeatureWallTourRailKeydown({
    railRefs,
    onSelectWorkflow: handleSelect
  })

  const isLastWorkflow = selectedIndex >= FEATURE_WALL_WORKFLOWS.length - 1
  const nextAgentsStep = inAgents ? nextTourStep(agentsSteps, agentsStepId) : undefined
  const nextWorkbenchStep = inWorkbench ? nextTourStep(workbenchSteps, workbenchStepId) : undefined
  const nextReviewStep = inReview ? nextTourStep(reviewSteps, reviewStepId) : undefined
  const hasNextSubStep = Boolean(nextAgentsStep ?? nextWorkbenchStep ?? nextReviewStep)
  const continueLabel = tourContinueLabel(isLastWorkflow && !hasNextSubStep, doneLabel, t)
  const handleContinue = useCallback((): void => {
    markWorkflowVisited(selected.id)
    if (inAgents) {
      markAgentStepVisited(agentsStepId)
      if (nextAgentsStep) {
        handleSelectAgentsStep(nextAgentsStep.id)
        return
      }
    }
    if (inWorkbench) {
      markWorkbenchStepVisited(workbenchStepId)
      if (nextWorkbenchStep) {
        handleSelectWorkbenchStep(nextWorkbenchStep.id)
        return
      }
    }
    if (inReview) {
      markReviewStepVisited(reviewStepId)
      if (nextReviewStep) {
        handleSelectReviewStep(nextReviewStep.id)
        return
      }
    }
    if (isLastWorkflow) {
      const exitAction = source === 'onboarding' ? 'onboarding_continue' : 'done'
      finishTour(onDone, () => markExitAction(exitAction))
      return
    }
    const nextWorkflow = FEATURE_WALL_WORKFLOWS[selectedIndex + 1]
    if (nextWorkflow) {
      handleSelect(nextWorkflow)
      railRefs.current[selectedIndex + 1]?.focus()
    }
  }, [
    agentsStepId,
    handleSelect,
    handleSelectAgentsStep,
    handleSelectReviewStep,
    handleSelectWorkbenchStep,
    inAgents,
    inReview,
    inWorkbench,
    isLastWorkflow,
    markAgentStepVisited,
    markExitAction,
    markReviewStepVisited,
    markWorkbenchStepVisited,
    markWorkflowVisited,
    nextAgentsStep,
    nextReviewStep,
    nextWorkbenchStep,
    onDone,
    reviewStepId,
    selected.id,
    selectedIndex,
    source,
    workbenchStepId
  ])

  useFeatureWallTourKeyboardShortcut({
    isOpen,
    enabled: enableKeyboardShortcut,
    onContinue: handleContinue
  })

  if (!isOpen) {
    return null
  }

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
