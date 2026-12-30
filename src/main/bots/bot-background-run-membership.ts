import {
  backgroundRunSessionIds,
  type BackgroundRuns
} from './automations/bot-background-run-history'

export function backgroundRunMembershipChanged(
  before: BackgroundRuns | undefined,
  after: BackgroundRuns | undefined
): boolean {
  return (
    before?.pastSessionIds !== after?.pastSessionIds ||
    before?.runs.length !== after?.runs.length ||
    (before?.runs.some((run, i) => run.sessionId !== after?.runs[i]?.sessionId) ?? false)
  )
}

export function updateBackgroundRunOwners(
  owners: Map<string, string>,
  botId: string,
  before: BackgroundRuns | undefined,
  after: BackgroundRuns | undefined
): void {
  if (!backgroundRunMembershipChanged(before, after)) {
    return
  }
  const was = new Set(before ? backgroundRunSessionIds(before) : [])
  const next = new Set(after ? backgroundRunSessionIds(after) : [])
  for (const id of was) {
    if (!next.has(id) && owners.get(id) === botId) {
      owners.delete(id)
    }
  }
  for (const id of next) {
    owners.set(id, botId)
  }
}
