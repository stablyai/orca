import { filePreviewForPath } from '../../../../../shared/file-preview/file-preview-kind'
import { isSvgFilePath } from '../../../../../shared/file-preview/svg-document'
import { TERMINAL_ARTIFACT_CHUNK_RUNTIME_CAPABILITY } from '../../../../../shared/file-access/files-runtime-capabilities'
import { bytesCustomEditorClaims } from '@/store/plugins/file-editors/plugin-custom-editors'
import { runtimeEnvironmentSupportsCapability } from '../../rpc/compatibility/runtime-capability-proof'

/** Built-in viewers that never write: not SVG (edited as markup) nor PDF (its form fields save). */
function isViewOnlyPreviewPath(filePath: string): boolean {
  const preview = filePreviewForPath(filePath)
  return preview !== null && preview.kind !== 'pdf' && !isSvgFilePath(filePath)
}

/**
 * Whether a read-only grant can show a file another workspace holds with nothing lost: a file some
 * editor can write stays with its holder. Rejects when the host or the plugin list gives no answer.
 */
export async function grantPreviewsInPlace(
  environmentId: string,
  filePath: string,
  tab?: { readOnly?: boolean }
): Promise<boolean> {
  return (
    isViewOnlyPreviewPath(filePath) &&
    (await runtimeEnvironmentSupportsCapability(
      environmentId,
      TERMINAL_ARTIFACT_CHUNK_RUNTIME_CAPABILITY,
      15_000
    )) &&
    // Why: moving a read-only tab to the holder would not make it editable.
    (tab?.readOnly === true || !(await bytesCustomEditorClaims(filePath)))
  )
}
