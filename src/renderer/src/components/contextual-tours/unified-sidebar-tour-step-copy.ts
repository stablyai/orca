import { translate } from '@/i18n/i18n'
import type {
  ContextualTourStepCopyOptions,
  LocalizedContextualTourStepCopy
} from './contextual-tour-step-copy'

type StepCopyThunk = (options?: ContextualTourStepCopyOptions) => LocalizedContextualTourStepCopy

export const UNIFIED_SIDEBAR_TOUR_STEP_COPY = {
  'unified-sidebar-view': () => ({
    title: translate(
      'components.contextualTours.unifiedSidebar.view.title',
      'Pick your sidebar view'
    ),
    body: '',
    primaryActionLabel: translate('components.contextualTours.unifiedSidebar.view.done', 'Done')
  })
} satisfies Record<string, StepCopyThunk>
