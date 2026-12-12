import type { TaskProvider } from '../../../src/shared/work-items/task-providers'

/**
 * The phone's task sources; never empty, falling back to GitHub like the shared availability filter.
 * Gitea needs a host that serves its list to phones; the new-workspace composer has no Gitea source yet.
 */
export function mobileTaskProviders(
  providers: readonly TaskProvider[],
  { giteaListed }: { giteaListed: boolean }
): TaskProvider[] {
  const supported = giteaListed
    ? [...providers]
    : providers.filter((provider) => provider !== 'gitea')
  return supported.length > 0 ? supported : ['github']
}
