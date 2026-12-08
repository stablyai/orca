import { editorModelRegistry } from '@/lib/editor/monaco/editor-model-registry'

export function fakeModel(text: string) {
  const state = { text, edits: 0 }
  const model = {
    isDisposed: () => false,
    getValue: () => state.text,
    getEOL: () => '\n',
    getFullModelRange: () => ({
      getEndPosition: () => ({ lineNumber: 2, column: 1 })
    }),
    pushStackElement: () => {},
    pushEOL: () => {},
    pushEditOperations: (
      _selections: unknown,
      ops: { range: { startLineNumber?: number }; text: string }[]
    ) => {
      state.edits += 1
      state.text =
        ops[0].range.startLineNumber === undefined ? ops[0].text : state.text + ops[0].text
    }
  }
  return { state, model }
}

export function registerModel(model: unknown): () => void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial Monaco; the save path reads only these members.
  return editorModelRegistry.register({
    Uri: { parse: (value: string) => value },
    editor: {
      getModel: () => model,
      getEditors: () => [],
      EndOfLineSequence: { LF: 0, CRLF: 1 }
    }
  } as never)
}
