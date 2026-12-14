import type { ConnectionPresentationModel } from '../../screen-state/use-mobile-tasks-connection-presentation'

type GiteaFilterModel = Pick<
  ConnectionPresentationModel,
  'giteaView' | 'giteaFilter' | 'setGiteaView' | 'setGiteaFilter'
>

/** Show and Which choices that differ from their defaults. */
export function giteaFiltersChanged(model: GiteaFilterModel): boolean[] {
  return [model.giteaView !== 'all', model.giteaFilter !== 'all']
}

export function resetGiteaFilters(model: GiteaFilterModel): void {
  model.setGiteaView('all')
  model.setGiteaFilter('all')
}
