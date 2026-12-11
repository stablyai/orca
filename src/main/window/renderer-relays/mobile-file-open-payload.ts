import type { RuntimeNotifier } from '../../runtime/client/events/runtime-notifier-contract'

type OpenFileArgs = Parameters<NonNullable<RuntimeNotifier['openFile']>>

// Payload for the renderer's 'ui:openFileFromMobile' channel; omits unset optional fields.
export function buildMobileFileOpenPayload(
  ...[
    worktreeId,
    filePath,
    relativePath,
    runtimeEnvironmentId,
    navigation,
    position,
    preview
  ]: OpenFileArgs
) {
  return {
    worktreeId,
    filePath,
    relativePath,
    runtimeEnvironmentId,
    ...(navigation ? { navigation } : {}),
    ...(position ? { position } : {}),
    ...(preview ? { preview } : {})
  }
}
