// The standalone CLI shares skill installation but has no desktop profile router.
export let desktopClaudeSkillHome: (() => Promise<string | undefined>) | undefined

export function setDesktopClaudeSkillHome(resolve: typeof desktopClaudeSkillHome): void {
  desktopClaudeSkillHome = resolve
}
