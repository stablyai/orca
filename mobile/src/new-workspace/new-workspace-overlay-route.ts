export const NEW_WORKSPACE_OVERLAY_PATH = '/new-workspace'

/**
 * `overHost` when it opens over a computer's screens, so what it starts opens there. `resume` when no
 * computer was asked for, so the one with the unsent text comes first.
 */
export function newWorkspaceOverlayHref(
  hostIds: readonly string[],
  {
    overHost = false,
    resume = false,
    project
  }: { overHost?: boolean; resume?: boolean; project?: string } = {}
) {
  return {
    pathname: NEW_WORKSPACE_OVERLAY_PATH,
    params: {
      hostIds: hostIds.join(','),
      ...(overHost ? { overHost: '1' } : {}),
      ...(resume ? { resume: '1' } : {}),
      ...(project ? { project } : {})
    }
  } as const
}

export function readOfferedHostIds(param: string): string[] {
  return param.split(',').filter((hostId) => hostId !== '')
}
