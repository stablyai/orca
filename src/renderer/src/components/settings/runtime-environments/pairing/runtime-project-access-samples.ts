import { REPO_COLORS } from '../../../../../../shared/repository/appearance/repo-badge-color'
import type { ShareableProject } from './RuntimeProjectAccessPicker'

const sample = (id: string, index: number, onSsh = false, hidden = false): ShareableProject => ({
  id,
  displayName: id,
  badgeColor: REPO_COLORS[index % REPO_COLORS.length],
  onSsh,
  hidden
})

/** Made-up projects for fixtures; never a real catalog. */
export const SAMPLE_PROJECTS: ShareableProject[] = [
  sample('web-app', 0),
  sample('api-server', 1),
  sample('design-system', 2),
  sample('billing', 3),
  sample('infra', 4, true),
  sample('legacy-site', 5, false, true)
]
