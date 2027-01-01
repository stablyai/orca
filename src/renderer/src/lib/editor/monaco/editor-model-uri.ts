import { URI } from 'monaco-editor/esm/vs/base/common/uri.js'
import { toEditorModelUriWith } from './editor-model-uri-core'

/** Use one round-trippable key for creation, lookup and ownership. Uri.file preserves Windows file schemes and closed-file undo; Uri.parse would treat drive letters as schemes. */
export function toEditorModelUri(filePath: string, ownerKey = ''): string {
  return toEditorModelUriWith(URI, filePath, ownerKey)
}
