import type { JSX } from 'react'
import type { FeatureWallWorkflow } from '../../../../../shared/feature-education/explore/feature-wall-workflows'
import type { FeatureWallOpenSourceTelemetry } from '../../../../../shared/telemetry/schemas/telemetry-property-schemas'
import type { AgentsStep } from '../../../../../shared/feature-education/explore/agents-orchestration-steps'
import type { WorkbenchStep } from '../../../../../shared/feature-education/explore/workbench-steps'
import type { ReviewStep } from '../../../../../shared/feature-education/explore/review-steps'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { InstalledAgentSkillState } from '@/hooks/skills/discovery/useInstalledAgentSkills'
import { cn } from '@/lib/class-names'
import { PreviewMedia, RelatedFeatures } from './FeatureWallPreview'
import { getLocalizedFeatureWallWorkflowCopy } from './feature-wall-tour-localized-copy'
import { TasksAnimatedVisual } from '../task-storyboard/TasksAnimatedVisual'
import { WorkspacesAnimatedVisual } from '../workspace-storyboard/WorkspacesAnimatedVisual'
import { WorkbenchAnimatedVisual } from '../workbench-storyboard/WorkbenchAnimatedVisual'
import { EditorAnimatedVisual } from '../editor-storyboard/EditorAnimatedVisual'
import { BrowserAnimatedVisual } from '../browser-storyboard/BrowserAnimatedVisual'
import { AgentsOrchestrationVisual } from '../agents-orchestration/AgentsOrchestrationVisual'
import { ReviewAnimatedVisual } from '../review-storyboard/ReviewAnimatedVisual'
import { GitHubRow, LinearRow } from '../../onboarding/IntegrationsStep'
import { OrchestrationSetupCard } from '../setup/agent-capabilities/OrchestrationSetupCard'
import { BrowserUseSkillSetupCard } from '../setup/agent-capabilities/BrowserUseSkillSetupCard'
import { UsageAccountsCard } from '../agents-orchestration/UsageAccountsCard'
import { AiCommitPrSettingsCard } from '../commit-pr-settings/AiCommitPrSettingsCard'
import { KeepAwakeCard } from './KeepAwakeCard'
import { useTranslate } from '@/i18n/use-translate'
import { getFeatureWallTourPageLayout, type FeatureWallTourPage } from './feature-wall-tour-page'

// The agents visual lays its pages out by pixel size, matching the stage it stands in.
const AGENTS_PANEL_SIZES = {
  statuses: { widthPx: 420, heightPx: 250 },
  orchestration: { widthPx: 520, heightPx: 392 },
  usage: { widthPx: 400, heightPx: 392 }
}
const ONBOARDING_AGENTS_PANEL_SIZES = {
  statuses: { widthPx: 420, heightPx: 200 },
  orchestration: { widthPx: 440, heightPx: 240 },
  usage: { widthPx: 360, heightPx: 320 }
}

type FeatureWallBodyProps = {
  selected: FeatureWallWorkflow
  posterUrl: string | null
  gifUrl: string | null
  showGif: boolean
  prefersReducedMotion: boolean
  source: FeatureWallOpenSourceTelemetry
  agentsActiveStep: AgentsStep | null
  workbenchActiveStep: WorkbenchStep | null
  reviewActiveStep: ReviewStep | null
  orchestrationSkill: InstalledAgentSkillState
  browserUseSkill: InstalledAgentSkillState
  onUsageAccountStateChange: () => void | Promise<void>
  settings: GlobalSettings | null
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function FeatureWallBody(props: FeatureWallBodyProps): JSX.Element {
  const page = getTourPage(props)
  return (
    <div className="flex min-h-full flex-col gap-4 px-8 pb-0 pt-1">
      {page ? <TourPage {...props} page={page} /> : <PicturePreview {...props} />}
    </div>
  )
}

/** Null when a workflow with steps has none selected. */
function getTourPage(props: FeatureWallBodyProps): FeatureWallTourPage | null {
  switch (props.selected.id) {
    case 'agents-orchestration':
      return props.agentsActiveStep?.id ?? null
    case 'workbench':
      return props.workbenchActiveStep?.id ?? null
    case 'review':
      return props.reviewActiveStep?.id ?? null
    case 'workspaces':
    case 'tasks':
      return props.selected.id
  }
}

function TourPage(props: FeatureWallBodyProps & { page: FeatureWallTourPage }): JSX.Element {
  const { page, prefersReducedMotion } = props
  const onboarding = props.source === 'onboarding'
  const layout = getFeatureWallTourPageLayout(page, onboarding)
  const setupControls = getSetupControls(page, props)
  const stage = (
    <div className={cn('flex w-full items-start justify-center', layout.stageHeight)}>
      {/* The visuals draw demo buttons that do nothing, so Tab and screen readers skip them. */}
      <div className={cn('max-w-full', layout.visualClassName)} inert>
        <TourVisual page={page} onboarding={onboarding} reducedMotion={prefersReducedMotion} />
      </div>
    </div>
  )
  return (
    <>
      <div className="grid grid-cols-1 items-start gap-7 justify-items-center">
        {onboarding && setupControls ? (
          <TourZone className="items-center">{stage}</TourZone>
        ) : (
          stage
        )}
      </div>
      {!setupControls ? null : onboarding ? (
        <StickySetup width={layout.setupWidth}>{setupControls}</StickySetup>
      ) : (
        <TourZone className={cn('mx-auto w-full', layout.setupWidth)}>{setupControls}</TourZone>
      )}
    </>
  )
}

function TourVisual(props: {
  page: FeatureWallTourPage
  onboarding: boolean
  reducedMotion: boolean
}): JSX.Element {
  const { page, onboarding, reducedMotion } = props
  switch (page) {
    case 'workspaces':
      return <WorkspacesAnimatedVisual reducedMotion={reducedMotion} />
    case 'tasks':
      return <TasksAnimatedVisual reducedMotion={reducedMotion} />
    case 'terminal':
      return <WorkbenchAnimatedVisual reducedMotion={reducedMotion} />
    case 'editor':
      return <EditorAnimatedVisual reducedMotion={reducedMotion} />
    case 'browser':
      return <BrowserAnimatedVisual reducedMotion={reducedMotion} />
    case 'notes':
    case 'pr-view':
    case 'ship':
      return <ReviewAnimatedVisual reducedMotion={reducedMotion} activeStepId={page} />
    case 'statuses':
    case 'usage':
    case 'orchestration':
      return (
        <AgentsOrchestrationVisual
          reducedMotion={reducedMotion}
          activeStepId={page}
          {...(onboarding ? ONBOARDING_AGENTS_PANEL_SIZES : AGENTS_PANEL_SIZES)[page]}
        />
      )
  }
}

/** The controls that let someone set up what the page shows. */
function getSetupControls(
  page: FeatureWallTourPage,
  props: FeatureWallBodyProps
): JSX.Element | null {
  switch (page) {
    case 'tasks':
      return (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <LinearRow compact />
          <GitHubRow compact />
        </div>
      )
    case 'statuses':
      return props.settings ? (
        <KeepAwakeCard settings={props.settings} updateSettings={props.updateSettings} />
      ) : null
    case 'usage':
      return <UsageAccountsCard onAccountStateChange={props.onUsageAccountStateChange} />
    case 'orchestration':
      return <OrchestrationSetupCard compact skill={props.orchestrationSkill} />
    case 'browser':
      return <BrowserUseSkillSetupCard compact skill={props.browserUseSkill} />
    case 'pr-view':
      return <GitHubRow compact />
    case 'ship':
      return <AiCommitPrSettingsCard />
    case 'workspaces':
    case 'terminal':
    case 'editor':
    case 'notes':
      return null
  }
}

/** Onboarding keeps the setup controls in view below a scrolling page. */
function StickySetup(props: { width: string | undefined; children: JSX.Element }): JSX.Element {
  const t = useTranslate()
  return (
    <div className="sticky bottom-0 z-10 -mx-8 mt-auto border-t border-border bg-card/95 px-8 py-3 backdrop-blur supports-[backdrop-filter]:bg-card/85">
      <TourZone
        className={cn(
          'scrollbar-sleek mx-auto max-h-[220px] w-full gap-2 overflow-y-auto',
          props.width
        )}
      >
        <>
          <div className="text-center text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
            {t('auto.components.feature.wall.FeatureWallBody.25ec5356d6', 'Setup')}
          </div>
          {props.children}
        </>
      </TourZone>
    </div>
  )
}

/** The workflow's recorded picture, for a workflow with no storyboard to show. */
function PicturePreview(props: FeatureWallBodyProps): JSX.Element {
  const { selected } = props
  return (
    <div className="grid grid-cols-1 items-start gap-7 lg:grid-cols-[minmax(0,1fr)_320px]">
      <PreviewMedia
        key={selected.id}
        posterUrl={props.posterUrl}
        gifUrl={props.gifUrl}
        showGif={props.showGif}
        workflowTitle={getLocalizedFeatureWallWorkflowCopy(selected.id).title}
      />
      <aside className="flex flex-col gap-5">
        {selected.relatedTileIds.length > 0 ? (
          <RelatedFeatures workflow={selected} source={props.source} />
        ) : null}
      </aside>
    </div>
  )
}

function TourZone(props: { className?: string; children: JSX.Element | null }): JSX.Element {
  const { className, children } = props
  return <div className={cn('flex min-w-0 flex-col', className)}>{children}</div>
}
