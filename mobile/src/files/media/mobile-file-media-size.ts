import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import {
  statRead,
  terminalArtifactStatRead,
  type MobileMediaDownloadTarget
} from './mobile-file-media-download'

/** The file's size, for display only: null when the host can't say (older host, dead grant). */
export async function readMobileFileMediaSize(
  client: MobileFilePreviewRpcSender,
  media: MobileMediaDownloadTarget,
  signal: AbortSignal
): Promise<number | null> {
  const options = { failWhenDisconnected: true, timeoutMs: 15_000, signal }
  try {
    const stat =
      'source' in media && media.source === 'terminalArtifact'
        ? terminalArtifactStatRead.interpret(
            await terminalArtifactStatRead.request(
              client,
              {
                worktree: `id:${media.artifact.worktreeId}`,
                absolutePath: media.artifact.absolutePath,
                grantId: media.artifact.grantId
              },
              options
            )
          )
        : 'relativePath' in media
          ? statRead.interpret(
              await statRead.request(
                client,
                { worktree: `id:${media.worktreeId}`, relativePath: media.relativePath },
                options
              )
            )
          : null
    return stat && !stat.isDirectory ? stat.size : null
  } catch {
    return null
  }
}
