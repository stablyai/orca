import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { GeneralSubPage } from '../general/general-sub-pages'
import type { McpServerSubPage } from '../mcp-servers/mcp-server-sub-page'
import type { ProjectSettingsSubpage } from '../repository/project/ProjectSettingsHub'

export type SettingsVisitPosition = {
  sectionId: string
  scrollTop: number
  host: RuntimeClientTarget
  generalSubPage: GeneralSubPage | null
  mcpServerSubPage: McpServerSubPage | null
  projectSubPage: ProjectSettingsSubpage | null
}

const RETURN_WINDOW_MS = 5 * 60 * 1000
let lastVisit: { position: SettingsVisitPosition; closedAt: number } | null = null

/** A brief return to Settings stays in this window; explicit navigation always starts its own visit. */
export function readRecentSettingsVisit(): SettingsVisitPosition | null {
  if (!lastVisit) {
    return null
  }
  const age = Date.now() - lastVisit.closedAt
  return age >= 0 && age < RETURN_WINDOW_MS ? lastVisit.position : null
}

export function rememberSettingsVisit(position: SettingsVisitPosition | null): void {
  lastVisit = position ? { position, closedAt: Date.now() } : null
}
