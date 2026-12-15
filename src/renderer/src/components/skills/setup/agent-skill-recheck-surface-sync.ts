import { notifyInstalledAgentSkillsRefreshed } from '@/hooks/skills/discovery/useInstalledAgentSkills'
import { refreshSkillFreshness } from '@/hooks/skills/freshness/useSkillFreshness'
import type { BundledSkillTarget } from '@/lib/skills/runtime/bundled-skill-target'

export function syncSurfacesAfterAgentSkillRecheck(
  freshnessSkillName?: string,
  target?: BundledSkillTarget | null
): void {
  notifyInstalledAgentSkillsRefreshed()
  if (freshnessSkillName) {
    void refreshSkillFreshness(true, target)
  }
}

export function recheckSurfacesAfterAgentSkillInstall(
  onRecheck: () => void | Promise<unknown>,
  freshnessSkillName?: string,
  target?: BundledSkillTarget | null
): void {
  void Promise.resolve(onRecheck()).then(() => {
    syncSurfacesAfterAgentSkillRecheck(freshnessSkillName, target)
  })
}
