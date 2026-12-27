import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { assertLocalCwdWorktreeSelector } from '../hosts/local-environment-selector'
import { getPresentStringFlag } from '../arguments/flags'
import {
  resolveCallerPaneWorktreeSelector,
  type WorkspaceSelectionPurpose
} from '../workspace-selection/caller-host-worktree-selection'
import { resolveCurrentWorktreeSelector } from '../workspace-selection/workspace-selector'

export type EmulatorCliTarget = {
  worktree?: string
  device?: string
  emulator?: string // Orca id from list
}

async function optionalCurrentWorktreeSelector(
  cwd: string,
  client: RuntimeClient,
  purpose: WorkspaceSelectionPurpose = 'worktree'
) {
  try {
    return await resolveCurrentWorktreeSelector(cwd, client, purpose)
  } catch (error) {
    if (
      error instanceof RuntimeClientError &&
      /^(selector_ambiguous|runtime_(unavailable|timeout|access_denied))$/.test(error.code)
    ) {
      throw error
    }
    return undefined
  }
}

export async function getEmulatorWorktreeSelector(
  flags: Map<string, string | boolean>,
  cwd: string,
  client: RuntimeClient
): Promise<string | undefined> {
  const explicit = getPresentStringFlag(flags, 'worktree')
  if (explicit === 'all') {
    return undefined
  }
  if (explicit) {
    if (explicit === 'active' || explicit === 'current') {
      assertLocalCwdWorktreeSelector(explicit, client)
      return resolveCurrentWorktreeSelector(cwd, client)
    }
    return explicit
  }
  if (client.isRemote) {
    return undefined
  }
  const terminalWorktreeId = process.env.ORCA_WORKTREE_ID
  if (terminalWorktreeId?.trim()) {
    const scoped = await resolveCallerPaneWorktreeSelector(terminalWorktreeId, client)
    if (scoped) {
      return scoped
    }
  }
  const folderWorkspaceId = process.env.ORCA_WORKSPACE_ID?.trim()
  if (folderWorkspaceId?.startsWith('folder:')) {
    return folderWorkspaceId
  }
  return optionalCurrentWorktreeSelector(cwd, client)
}

export async function getEmulatorCommandTarget(
  flags: Map<string, string | boolean>,
  cwd: string,
  client: RuntimeClient
): Promise<EmulatorCliTarget> {
  const device = getPresentStringFlag(flags, 'device')
  const emulator = getPresentStringFlag(flags, 'emulator')
  const worktree = await getEmulatorWorktreeSelector(flags, cwd, client)
  return { device, emulator, worktree }
}
