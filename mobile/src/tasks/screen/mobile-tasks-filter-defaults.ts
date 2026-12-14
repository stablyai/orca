import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { getDefaultPresetForGitHubTaskKind } from '../../../../src/shared/work-items/task-github-search'

export function githubPresetIsDefault(model: ConnectionPresentationModel): boolean {
  return (
    model.githubPreset === getDefaultPresetForGitHubTaskKind(model.githubKind) ||
    model.githubPreset === model.defaultGitHubPreset
  )
}

export function reposNarrowed(model: ConnectionPresentationModel): boolean {
  return model.effectiveRepoIds.size > 0 && model.effectiveRepoIds.size < model.hostedRepos.length
}
