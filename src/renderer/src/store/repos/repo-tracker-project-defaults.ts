import { normalizeJiraProjectReference } from '../../../../shared/jira/jira-project-reference'
import { normalizeItsaplanProjectReference } from '../../../../shared/itsaplan/itsaplan-project-reference'
import type { RepoUpdate } from './repo-state'

export function sanitizeTrackerProjectDefaults(sanitized: RepoUpdate): void {
  if ('defaultJiraProject' in sanitized) {
    const reference = normalizeJiraProjectReference(sanitized.defaultJiraProject)
    if (reference === undefined) {
      delete sanitized.defaultJiraProject
    } else {
      sanitized.defaultJiraProject = reference
    }
  }
  if ('defaultItsaplanProject' in sanitized) {
    const reference = normalizeItsaplanProjectReference(sanitized.defaultItsaplanProject)
    if (reference === undefined) {
      delete sanitized.defaultItsaplanProject
    } else {
      sanitized.defaultItsaplanProject = reference
    }
  }
}
