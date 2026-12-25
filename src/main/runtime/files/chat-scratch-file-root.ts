import { lstat } from 'node:fs/promises'
import { basename, join, relative, sep } from 'node:path'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { LocalPathAuthorizationOptions } from '../../providers/filesystem/local-provider'
import { resolveAuthorizedPath } from '../../ipc/filesystem/access/filesystem-auth'
import {
  isENOENT,
  normalizeExistingPath
} from '../../filesystem/local-file-io/filesystem-path-containment'
import {
  BROWSER_SCREENSHOT_DIR,
  COMPUTER_SCREENSHOT_DIR,
  isNativeChatScratchFolderName,
  nativeChatScratchRootFor
} from '../../native-chat/conversation-files/native-chat-scratch-folder'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { getFloatingWorkspaceFileRoots } from '../../ipc/worktrees/floating-workspace-directory'

const PATH_SELECTOR_PREFIX = 'path:'

function chatScratchRoot(): string {
  return nativeChatScratchRootFor(getProfileUserDataPath())
}

// The runtime has no producing-chat identity. Only chat cleanup may remove a capture tree.
function coversChatScreenshots(root: string, path: string): boolean {
  const [session, child] = relative(root, path).toLowerCase().split(sep, 2)
  return (
    session === '' ||
    (isNativeChatScratchFolderName(session) &&
      (child === undefined ||
        child === BROWSER_SCREENSHOT_DIR ||
        child === COMPUTER_SCREENSHOT_DIR))
  )
}

export async function resolveRuntimeAuthorizedPath(
  targetPath: string,
  store: RuntimeStore,
  { mutation, ...options }: LocalPathAuthorizationOptions = {}
): Promise<string> {
  const floating = await getFloatingWorkspaceFileRoots(store)
  const root = chatScratchRoot()
  const authorized = await resolveAuthorizedPath(targetPath, store, {
    ...options,
    extraRoots: [root, ...floating.extraRoots],
    exactRoots: floating.exactRoots
  })
  if (
    mutation &&
    (coversChatScreenshots(root, targetPath) ||
      coversChatScreenshots(root, authorized) ||
      (authorized.toLowerCase().includes(basename(root)) &&
        coversChatScreenshots(await normalizeExistingPath(root), authorized)))
  ) {
    throw new Error('Chat screenshots and their containing folders are read-only.')
  }
  return authorized
}

export function isChatScratchWorktreeId(worktreeId: string): boolean {
  return worktreeId.startsWith(PATH_SELECTOR_PREFIX)
}

/** Only this host's exact scratch-root/32-hex folder may answer; reject lookalike roots and symlinks. */
export async function resolveChatScratchSelectorFolder(selector: string): Promise<string | null> {
  if (!selector.startsWith(PATH_SELECTOR_PREFIX)) {
    return null
  }
  const folder = selector.slice(PATH_SELECTOR_PREFIX.length)
  // Only the canonical spelling: a trailing separator would make lstat follow a symlinked folder.
  if (
    folder !== join(chatScratchRoot(), basename(folder)) ||
    !isNativeChatScratchFolderName(basename(folder))
  ) {
    return null
  }
  try {
    return (await lstat(folder)).isDirectory() ? folder : null
  } catch (error) {
    if (isENOENT(error)) {
      return null
    }
    throw error
  }
}
