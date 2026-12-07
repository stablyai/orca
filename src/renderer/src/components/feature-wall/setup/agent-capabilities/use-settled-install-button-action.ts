import { useState } from 'react'
import type { BundledSkillInstallActionState } from '@/hooks/skills/installation/use-bundled-skill-install-action'

/** Keeps the last planned button action while a re-plan loads so the label doesn't flash. */
export function useSettledInstallButtonAction(
  action: BundledSkillInstallActionState | undefined
): BundledSkillInstallActionState | undefined {
  const [settled, setSettled] = useState<BundledSkillInstallActionState>()
  // Why only run/replace: other kinds hide or swap out the button, so a stale one would mislead.
  const next =
    action?.kind === 'loading'
      ? settled
      : action?.kind === 'run' || action?.kind === 'replace'
        ? action
        : undefined
  if (next !== settled) {
    setSettled(next)
  }
  return next ?? action
}
