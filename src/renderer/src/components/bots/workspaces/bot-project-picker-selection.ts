import { BOT_MAX_BOUND_PROJECTS } from '#shared/bot-types'

/** Keep only selections available on the host being picked, so display count matches what Create sends. */
function visibleSelections(
  previous: readonly string[],
  availableIds: ReadonlySet<string>
): string[] {
  return previous.filter((id) => availableIds.has(id))
}

/** Add or remove one Project, keeping the host's visible selections within the Project limit. */
export function toggleBotProjectSelection(
  previous: readonly string[],
  projectId: string,
  availableIds: ReadonlySet<string>,
  multiSupported: boolean
): string[] {
  const visible = visibleSelections(previous, availableIds)
  if (visible.includes(projectId)) {
    return visible.filter((id) => id !== projectId)
  }
  if (!multiSupported) {
    return [projectId]
  }
  return visible.length >= BOT_MAX_BOUND_PROJECTS ? visible : [...visible, projectId]
}

/** Append a newly added Project, replacing or capping by host support and the Project limit. */
export function addBotProjectSelection(
  previous: readonly string[],
  projectId: string,
  availableIds: ReadonlySet<string>,
  multiSupported: boolean
): string[] {
  const visible = visibleSelections(previous, availableIds)
  if (visible.includes(projectId)) {
    return visible
  }
  if (!multiSupported) {
    return [projectId]
  }
  return visible.length >= BOT_MAX_BOUND_PROJECTS ? visible : [...visible, projectId]
}
