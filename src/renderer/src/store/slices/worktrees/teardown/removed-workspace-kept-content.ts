/** The user removed these workspaces here: main must not keep their unsaved texts for a return. */
export function forgetRemovedWorkspaceContent(
  environmentId: string | null | undefined,
  workspacesRemoved: readonly string[]
): void {
  if (environmentId && workspacesRemoved.length > 0) {
    void window.api?.session
      ?.savePureClientDesktopOverlay?.(environmentId, { workspacesRemoved })
      ?.catch((error) => console.warn('[layout-owner] a removed workspace kept its texts', error))
  }
}
