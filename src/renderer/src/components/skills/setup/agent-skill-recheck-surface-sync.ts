import type { BundledSkillTarget } from '@/lib/skills/runtime/bundled-skill-target'
import { notifyInstalledAgentSkillsRefreshed } from '@/hooks/skills/discovery/useInstalledAgentSkills'
import { refreshSkillFreshness } from '@/hooks/skills/freshness/useSkillFreshness'

export function syncSurfacesAfterAgentSkillRecheck(target?: BundledSkillTarget | null): void {
  notifyInstalledAgentSkillsRefreshed()
  if (target) {
    void refreshSkillFreshness(target)
  }
}

export function recheckSurfacesAfterAgentSkillInstall(
  onRecheck: () => void | Promise<unknown>,
  target?: BundledSkillTarget | null
): void {
  void Promise.resolve(onRecheck()).then(() => {
    syncSurfacesAfterAgentSkillRecheck(target)
  })
}
