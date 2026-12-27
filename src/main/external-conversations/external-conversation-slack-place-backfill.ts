import type { Automation } from '../../shared/automations/automation-definition'
import type { ReadonlyAutomationRun } from '../../shared/automations/history/automation-run'
import type {
  ExternalConversationLink,
  SlackPlace
} from '../../shared/connectors/external-conversation-link'
import { parseSlackPlace } from '../../shared/connectors/slack-mirror-state'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { writeWorkspaceRecord } from '../runtime/workspaces/metadata/workspace-activity-records'
import { linksOf, type ExternalConversationLinkStore } from './external-conversation-links'

type BackfillStore = ExternalConversationLinkStore & {
  listAutomations?: () => readonly Pick<Automation, 'id' | 'bot'>[]
  listAutomationRunsByAutomation?: (
    ids: readonly string[]
  ) => Map<string, readonly ReadonlyAutomationRun[]>
  listAutomationRuns?: () => readonly ReadonlyAutomationRun[]
}

function slackBackfillRuns(store: BackfillStore): readonly ReadonlyAutomationRun[] {
  if (store.listAutomations && store.listAutomationRunsByAutomation) {
    const ids = store.listAutomations().flatMap((a) => (a.bot ? [a.id] : []))
    return ids.length > 0 ? [...store.listAutomationRunsByAutomation(ids).values()].flat() : []
  }
  return store.listAutomationRuns?.() ?? []
}

/** One-shot startup backfill of validated `slackPlace` for persisted opaque Slack bot links. */
export function backfillOpaqueSlackPlaces(store: BackfillStore): number {
  const byFolder: {
    folderId: string
    links: ExternalConversationLink[]
    missingIds: Set<string>
  }[] = []
  const needed = new Set<string>()
  for (const folder of store.getFolderWorkspaces?.() ?? []) {
    if (!Array.isArray(folder.externalConversations) || folder.externalConversations.length === 0) {
      continue
    }
    const links = linksOf(folder.externalConversations)
    const missingIds = new Set<string>()
    for (const link of links) {
      if (
        link.source === 'slack' &&
        link.bot?.kind === 'bot' &&
        !link.slackPlace &&
        !link.slackPlaceChecked &&
        parseSlackPlace(link.externalId) === null
      ) {
        missingIds.add(link.externalId)
        needed.add(link.externalId)
      }
    }
    if (missingIds.size > 0) {
      byFolder.push({ folderId: folder.id, links, missingIds })
    }
  }
  if (needed.size === 0) {
    return 0
  }
  const places = new Map<string, SlackPlace>()
  for (const run of slackBackfillRuns(store)) {
    const event = run.event
    const externalId =
      run.trigger !== 'manual' &&
      event?.source === 'slack' &&
      event.conversation?.source === 'slack'
        ? event.conversation.externalId
        : null
    if (!externalId || !needed.has(externalId) || places.has(externalId)) {
      continue
    }
    const place = parseSlackPlace(event?.subject)
    if (place) {
      places.set(externalId, place)
      if (places.size === needed.size) {
        break
      }
    }
  }
  let updated = 0
  for (const { folderId, links, missingIds } of byFolder) {
    let folderUpdated = 0
    const next = links.map((link) => {
      if (link.source !== 'slack' || !missingIds.has(link.externalId)) {
        return link
      }
      const slackPlace = places.get(link.externalId)
      if (slackPlace) {
        folderUpdated += 1
        return { ...link, slackPlace }
      }
      return { ...link, slackPlaceChecked: true as const }
    })
    try {
      writeWorkspaceRecord(
        store,
        { worktreeId: folderWorkspaceKey(folderId), sshHostId: null },
        { externalConversations: next }
      )
      updated += folderUpdated
    } catch (error) {
      console.warn('[connectors] could not backfill Slack coordinates for folder', folderId, error)
    }
  }
  return updated
}
