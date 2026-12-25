import { lstat } from 'node:fs/promises'
import { basename, join, relative, sep } from 'node:path'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { LocalPathAuthorizationOptions } from '../../providers/filesystem/local-provider'
import { resolveAuthorizedPath } from '../../ipc/filesystem/access/filesystem-auth'
import {
  isDescendantOrEqualExact,
  isENOENT,
  normalizeExistingPath
} from '../../filesystem/local-file-io/filesystem-path-containment'
import {
  CHAT_CAPTURE_MARKER,
  isNativeChatScratchFolderName,
  nativeChatScratchRootFor
} from '../../native-chat/conversation-files/native-chat-scratch-folder'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { getFloatingWorkspaceFileRoots } from '../../workspaces/paths/floating-workspace-directory'

const PATH_SELECTOR_PREFIX = 'path:'

function chatScratchRoot(): string {
  return nativeChatScratchRootFor(getProfileUserDataPath())
}

export class ChatCaptureAccessError extends Error {
  constructor() {
    super('Chat screenshots are private.')
  }
}

// Workspace RPCs have no producing-chat identity. Chat image reads use their own path policy.
export async function assertOutsideChatCaptures(path: string, mutation = false): Promise<void> {
  const root = await normalizeExistingPath(chatScratchRoot())
  if (!isDescendantOrEqualExact(path, root)) {
    return
  }
  const [session, child] = relative(root, path).split(sep, 2)
  if (!child) {
    if (mutation) {
      throw new ChatCaptureAccessError()
    }
    return
  }

  // Look up the marker through the actual directory, including Windows short names.
  const directory = join(root, session, child)
  try {
    if (
      (await lstat(directory)).isDirectory() &&
      (await lstat(join(directory, CHAT_CAPTURE_MARKER))).isFile()
    ) {
      throw new ChatCaptureAccessError()
    }
  } catch (error) {
    if (!isENOENT(error)) {
      throw error
    }
  }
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
  if (mutation && targetPath === root) {
    throw new ChatCaptureAccessError()
  }
  await assertOutsideChatCaptures(authorized, mutation)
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
