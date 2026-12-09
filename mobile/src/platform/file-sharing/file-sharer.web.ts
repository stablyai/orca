import { useMemo } from 'react'
import { parseExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { translate } from '../../i18n/mobile-i18n'
import {
  NativeVerbError,
  useNativeVerbs
} from '../../mobile-web-shell/bridge/native-capabilities/use-native-verbs'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { FileShareRefusedError, type FileSharer, type ShareableFile } from './file-sharer-contract'

// Older shells lack the verb, so callers get null and offer no Share.
export function useFileSharer(): FileSharer | null {
  const verbs = useNativeVerbs()
  const server = parseExecutionHostId(useWorkspaceExecutionHost())
  const executionHost = server?.kind === 'runtime' ? server.id : undefined
  return useMemo(() => {
    if (!verbs.canShareFiles) {
      return null
    }
    const refusal = (file: ShareableFile, saving: boolean, error: unknown): unknown => {
      if (!(error instanceof NativeVerbError)) {
        return error
      }
      // A shell from before saving, or attachment and outside-workspace files, refuses their params; only an app update helps.
      if (error.reason === 'native_verb_params' && (saving || !('relativePath' in file))) {
        return new FileShareRefusedError(
          translate(
            'files.fileExplorerRowActions.shareNeedsAppUpdate',
            'This needs a newer version of Orca Mobile'
          )
        )
      }
      if (error.reason === 'native_image_permission_denied') {
        return new FileShareRefusedError(
          translate(
            'chat.nativeChatImageViewer.photosAccessDenied',
            'Allow Orca to add photos in Settings'
          )
        )
      }
      if (error.reason === 'native_media_too_large') {
        return new FileShareRefusedError(
          translate(
            'files.fileExplorerRowActions.shareTooLarge',
            'Files larger than 256 MB can’t be shared from the phone'
          )
        )
      }
      if (error.reason === 'native_file_host_outdated') {
        return new FileShareRefusedError(
          translate(
            'files.fileExplorerRowActions.shareHostOutdated',
            'Update Orca where this workspace runs to share files'
          )
        )
      }
      return error
    }
    const scoped = (file: ShareableFile) => ({
      ...file,
      ...(executionHost ? { executionHost } : {})
    })
    return {
      share: (file) =>
        verbs.shareFile(scoped(file)).catch((error: unknown) => {
          throw refusal(file, false, error)
        }),
      save: (file) =>
        verbs.saveFile(scoped(file)).catch((error: unknown) => {
          throw refusal(file, true, error)
        }),
      cancel: () => {
        void verbs.cancelFileShare().catch(() => {})
      }
    }
  }, [verbs, executionHost])
}
