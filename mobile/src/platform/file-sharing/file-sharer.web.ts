import { useMemo } from 'react'
import { parseExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { translate } from '../../i18n/mobile-i18n'
import {
  NativeVerbError,
  useNativeVerbs
} from '../../mobile-web-shell/bridge/native-capabilities/use-native-verbs'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { isRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import { FileShareRefusedError, type FileSharer } from './file-sharer-contract'

// Names the refusals retrying cannot fix; anything else stays as it came.
function withRefusalCopy(error: unknown, tooLarge: string, hostOutdated: string): unknown {
  const reason = error instanceof NativeVerbError ? error.reason : null
  return reason === 'native_media_too_large'
    ? new FileShareRefusedError(tooLarge)
    : reason === 'native_file_host_outdated'
      ? new FileShareRefusedError(hostOutdated)
      : error
}

function shareRefusal(error: unknown): unknown {
  return withRefusalCopy(
    error,
    translate(
      'files.fileExplorerRowActions.shareTooLarge',
      'Files larger than 256 MB can’t be shared from the phone'
    ),
    translate(
      'files.fileExplorerRowActions.shareHostOutdated',
      'Update Orca where this workspace runs to share files'
    )
  )
}

// Older shells lack the verb, so callers get null and offer no Share.
export function useFileSharer(): FileSharer | null {
  const verbs = useNativeVerbs()
  const server = parseExecutionHostId(useWorkspaceExecutionHost())
  const executionHost = server?.kind === 'runtime' ? server.id : undefined
  return useMemo(() => {
    if (!verbs.canShareFiles) {
      return null
    }
    const host = executionHost ? { executionHost } : {}
    return {
      share: async (file) => {
        try {
          await verbs.shareFile({ ...file, ...host })
        } catch (error) {
          throw shareRefusal(error)
        }
      },
      cancel: () => {
        void verbs.cancelFileShare().catch(() => {})
      },
      shareGranted: verbs.canShareArtifacts
        ? async (file) => {
            try {
              await verbs.shareArtifact({ ...file, ...host })
            } catch (error) {
              throw shareRefusal(error)
            }
          }
        : null,
      saveVideo: verbs.canSaveVideos
        ? async (file) => {
            try {
              await verbs.saveVideo({ ...file, ...host })
            } catch (error) {
              // The copy may still reach the gallery, so an offered Retry could add a duplicate.
              if (isRpcDeliveryUnknown(error)) {
                throw new FileShareRefusedError(
                  translate(
                    'files.filePreviewShare.videoSaveUnconfirmed',
                    'Couldn’t confirm the save. Check your gallery before saving again.'
                  )
                )
              }
              if (
                error instanceof NativeVerbError &&
                error.reason === 'native_image_permission_denied'
              ) {
                throw new FileShareRefusedError(
                  translate(
                    'chat.nativeChatImageViewer.photosAccessDenied',
                    'Allow Orca to add photos in Settings'
                  )
                )
              }
              throw withRefusalCopy(
                error,
                translate(
                  'files.filePreviewShare.videoTooLarge',
                  'Videos over 256 MB can’t be saved to the phone'
                ),
                translate(
                  'files.filePreviewShare.videoHostOutdated',
                  'Update Orca where this workspace runs to save videos'
                )
              )
            }
          }
        : null,
      cancelVideoSave: () => {
        void verbs.cancelVideoSave().catch(() => {})
      }
    }
  }, [verbs, executionHost])
}
