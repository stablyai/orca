import type { NotionConnectionStatus } from '../../../../shared/notion/notion-types'
import type { QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'

/** How often an open window reads the organisation's Notion tasks again. */
export const NOTION_REFRESH_MS = 60_000

export type QuiboOrgNotion = {
  /** Sent with every Notion call. Undefined on an older computer, which knows one connection only. */
  organisationId: string | undefined
  /** Read this organisation's tasks from Notion. */
  showsTasks: boolean
  /** The organisation has no connection and can get one here. */
  needsConnection: boolean
  /** Null when this computer cannot connect Notion per organisation. */
  status: NotionConnectionStatus | null
}

// The connection from before organisations had their own shows its tasks here only, as it always did.
function readsSharedConnection(org: QuiboOrgSummary): boolean {
  return org.name.toLowerCase().includes('learning heroes')
}

export function resolveQuiboOrgNotion(
  org: QuiboOrgSummary | null,
  status: NotionConnectionStatus
): QuiboOrgNotion {
  if (!org || org.stableId === null) {
    return { organisationId: undefined, showsTasks: false, needsConnection: false, status: null }
  }
  if (org.stableId === undefined) {
    return {
      organisationId: undefined,
      showsTasks: readsSharedConnection(org),
      needsConnection: false,
      status: null
    }
  }
  const { scope, connected } = status
  return {
    organisationId: org.stableId,
    showsTasks:
      connected && (scope === 'own' || (scope === 'shared' && readsSharedConnection(org))),
    needsConnection: scope === 'own' && !connected,
    status: scope ? status : null
  }
}
