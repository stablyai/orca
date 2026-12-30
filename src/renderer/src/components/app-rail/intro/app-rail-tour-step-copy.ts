import { translate } from '@/i18n/i18n'
import type { LocalizedContextualTourStepCopy } from '../../contextual-tours/contextual-tour-step-copy'

/** Copy for the App rail intro's tour; thunks so translate() runs in the language active at render time. */
export const APP_RAIL_TOUR_STEP_COPY = {
  'app-rail-activity': () => ({
    title: translate(
      'components.contextualTours.appRail.activity.title',
      'Know when agents need you'
    ),
    body: translate(
      'components.contextualTours.appRail.activity.body',
      'Questions, finished runs and bot requests land in one inbox. A blue dot means something’s waiting.'
    )
  }),
  'app-rail-pages': () => ({
    title: translate(
      'components.contextualTours.appRail.pages.title',
      'Every page, one click away'
    ),
    body: translate(
      'components.contextualTours.appRail.pages.body',
      'Tasks, Automations, Skills and more live on the rail now. Use ••• to choose which ones show.'
    )
  }),
  'app-rail-hide': () => ({
    title: translate(
      'components.contextualTours.appRail.hide.title',
      'Need the room? Tuck it away'
    ),
    body: translate(
      'components.contextualTours.appRail.hide.body',
      'Use the tab on the rail’s edge to toggle auto-hide. After the tour, point at the left edge of the window to reveal a hidden rail.'
    ),
    primaryActionLabel: translate('components.contextualTours.appRail.hide.action', 'Done')
  })
} satisfies Record<
  'app-rail-activity' | 'app-rail-pages' | 'app-rail-hide',
  () => LocalizedContextualTourStepCopy
>
