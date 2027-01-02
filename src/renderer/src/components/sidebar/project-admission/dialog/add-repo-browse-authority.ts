import type { ParsedExecutionHost } from '#shared/execution-host/execution-host'

type AddRepoBrowseAuthorityActions = {
  browseLocal: () => void
  browseRuntime: () => void
}

export function routeAddRepoBrowse(
  host: ParsedExecutionHost | null,
  actions: AddRepoBrowseAuthorityActions
): void {
  if (host?.kind === 'runtime') {
    actions.browseRuntime()
    return
  }
  if (host?.kind === 'local') {
    actions.browseLocal()
  }
}
