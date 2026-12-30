/** Manage Projects follows the composer's selected checkout, falling back only when it has no repo. */
export function newWorkspaceManageProjectsRepoId(
  selectedCheckoutRepoId: string | null | undefined,
  fallbackRepoId: string | null | undefined
): string | null {
  return selectedCheckoutRepoId ?? fallbackRepoId ?? null
}
