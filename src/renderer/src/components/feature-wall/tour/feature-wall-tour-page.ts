import type { AgentsStepId } from '#shared/feature-education/explore/agents-orchestration-steps'
import type { ReviewStepId } from '#shared/feature-education/explore/review-steps'
import type { WorkbenchStepId } from '#shared/feature-education/explore/workbench-steps'

/** What the tour shows at one time: a whole workflow, or one step of a workflow that has steps. */
export type FeatureWallTourPage =
  | 'workspaces'
  | 'tasks'
  | AgentsStepId
  | WorkbenchStepId
  | ReviewStepId

type FeatureWallTourPageLayout = {
  visualClassName: string
  /** Fixed, so a visual that grows cannot move the setup controls below it. */
  stageHeight: string
  /** Only on pages with setup controls. */
  setupWidth?: string
}

const PAGE_LAYOUTS: Record<FeatureWallTourPage, FeatureWallTourPageLayout> = {
  workspaces: { visualClassName: 'w-[440px]', stageHeight: 'h-[330px]' },
  tasks: {
    visualClassName: 'w-[520px]',
    stageHeight: 'h-[288px]',
    setupWidth: 'max-w-[760px]'
  },
  statuses: {
    visualClassName: 'w-[420px]',
    stageHeight: 'h-[250px]',
    setupWidth: 'max-w-[520px]'
  },
  orchestration: {
    visualClassName: 'w-[520px] translate-x-6',
    stageHeight: 'h-[392px]',
    setupWidth: 'max-w-[400px]'
  },
  usage: {
    visualClassName: 'w-[400px]',
    stageHeight: 'h-[392px]',
    setupWidth: 'max-w-[440px]'
  },
  terminal: { visualClassName: 'w-[560px]', stageHeight: 'h-[340px]' },
  editor: { visualClassName: 'w-[600px]', stageHeight: 'h-[390px]' },
  browser: {
    visualClassName: 'w-[480px]',
    stageHeight: 'h-[270px]',
    setupWidth: 'max-w-[400px]'
  },
  notes: { visualClassName: 'w-[480px]', stageHeight: 'h-[416px]' },
  'pr-view': {
    visualClassName: 'w-[480px]',
    stageHeight: 'h-[416px]',
    setupWidth: 'max-w-[420px]'
  },
  ship: {
    visualClassName: 'w-[480px]',
    stageHeight: 'h-[416px]',
    setupWidth: 'max-w-[420px]'
  }
}

/** Onboarding has less room; pages not listed look the same there. */
const ONBOARDING_PAGE_LAYOUTS: Partial<Record<FeatureWallTourPage, FeatureWallTourPageLayout>> = {
  statuses: {
    visualClassName: 'w-[420px]',
    stageHeight: 'h-[200px]',
    setupWidth: 'max-w-[360px]'
  },
  orchestration: {
    visualClassName: 'w-[440px]',
    stageHeight: 'h-[240px]',
    setupWidth: 'max-w-[360px]'
  },
  usage: {
    visualClassName: 'w-[360px]',
    stageHeight: 'h-[320px]',
    setupWidth: 'max-w-[400px]'
  },
  browser: {
    visualClassName: 'w-[460px]',
    stageHeight: 'h-[270px]',
    setupWidth: 'max-w-[340px]'
  }
}

export function getFeatureWallTourPageLayout(
  page: FeatureWallTourPage,
  onboarding: boolean
): FeatureWallTourPageLayout {
  return (onboarding && ONBOARDING_PAGE_LAYOUTS[page]) || PAGE_LAYOUTS[page]
}
