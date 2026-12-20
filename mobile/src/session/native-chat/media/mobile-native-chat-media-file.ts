import { useEffect, useState } from 'react'
import type { RuntimeNativeChatFileContext } from '../../../../../src/shared/native-chat/file-access/native-chat-file-context'
import {
  mobileFileMedia,
  mobileTerminalArtifactMedia,
  type MobileFileMedia
} from '../../../files/media/mobile-file-media'
import { terminalArtifactPathResolve } from '../../../files/preview/mobile-file-preview-operations'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'

/** The chat whose replies name files: its host, workspace and folder. */
export type MobileNativeChatMediaSource = {
  client: RpcClient
  worktreeId: string
  connected: boolean
  cwd?: string
  nativeChatContext?: RuntimeNativeChatFileContext
}

/** Null when the host has no such file. */
export async function resolveMobileNativeChatMedia(
  source: MobileNativeChatMediaSource,
  pathText: string
): Promise<MobileFileMedia | null> {
  const { client, worktreeId, cwd, nativeChatContext } = source
  const chat = { ...(cwd ? { cwd } : {}), ...(nativeChatContext ? { nativeChatContext } : {}) }
  const reply = await terminalArtifactPathResolve.request(
    client,
    { worktree: `id:${worktreeId}`, pathText, crossWorkspace: true, ...chat },
    { timeoutMs: 10_000 }
  )
  const resolved = terminalArtifactPathResolve.interpret(reply)
  if (!resolved.accepted) {
    throw new Error('The host could not resolve this file')
  }
  const { exists, isDirectory, openTarget, worktree, relativePath } = resolved.value
  if (!exists || isDirectory) {
    return null
  }
  const owner = typeof worktree === 'string' && worktree.trim() ? worktree.trim() : worktreeId
  if (openTarget?.kind === 'absolute-file' && openTarget.absolutePath && openTarget.grantId) {
    return mobileTerminalArtifactMedia({
      source: 'terminalArtifact',
      worktreeId: owner,
      absolutePath: openTarget.absolutePath,
      grantId: openTarget.grantId,
      pathText,
      ...chat
    })
  }
  const opened = openTarget?.kind === 'worktree-file' ? openTarget.relativePath : relativePath
  return typeof opened === 'string' ? mobileFileMedia(owner, opened) : null
}

type MediaFile = (
  | { status: 'ready'; media: MobileFileMedia }
  | { status: 'missing' | 'failed' }
) & { scope: string }

/** Null while the host is asked or away. */
export function useMobileNativeChatMediaFile(
  source: MobileNativeChatMediaSource,
  pathText: string
): { file: MediaFile | null; retry: () => void } {
  const [attempt, setAttempt] = useState(0)
  const [file, setFile] = useState<MediaFile | null>(null)
  const { worktreeId, cwd, nativeChatContext } = source
  const scope = JSON.stringify([worktreeId, cwd, nativeChatContext, pathText])
  useEffect(() => {
    if (!source.connected) {
      return
    }
    let live = true
    resolveMobileNativeChatMedia(source, pathText).then(
      (media) =>
        live && setFile(media ? { status: 'ready', media, scope } : { status: 'missing', scope }),
      // A file already found keeps playing through a reconnect's failed check, not a new path's.
      () =>
        live &&
        setFile((held) =>
          held?.status === 'ready' && held.scope === scope ? held : { status: 'failed', scope }
        )
    )
    return () => {
      live = false
    }
  }, [source, pathText, scope, attempt])
  return {
    // An answer for another folder or path is not this card's, even while the host is away.
    file: file?.scope === scope ? file : null,
    retry: () => {
      setFile(null)
      setAttempt((value) => value + 1)
    }
  }
}
