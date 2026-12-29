import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { EditorBufferViewIndex } from '@/store/slices/editor/buffers/editor-buffer-views'
import {
  editorBufferRouteInputsEqual,
  type EditorBufferRouteState
} from '@/store/slices/editor/buffers/editor-buffer-identity-cache'
import { getEditorModelOwnerKey } from '@/lib/editor/monaco/editor-model-owner'

type OwnerKeyState = EditorBufferRouteState & Partial<EditorBufferViewIndex>

export function ownerInputsEqual(a: OwnerKeyState, b: OwnerKeyState): boolean {
  return a.editorBufferIdOf === b.editorBufferIdOf && editorBufferRouteInputsEqual(a, b)
}

/** One cache per set of route inputs. A cache must not pin the store snapshot or its drafts. */
export function createEditorModelOwnerKeyCache() {
  const keys = new WeakMap<OpenFile, string>()
  return (file: OpenFile, state: OwnerKeyState): string => {
    let key = keys.get(file)
    if (key === undefined) {
      key = getEditorModelOwnerKey(file, state)
      keys.set(file, key)
    }
    return key
  }
}
