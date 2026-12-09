const BOM = '\uFEFF'

/** Monaco keeps a leading BOM out of model text, so comparing with it would make every mount look stale. */
export function withoutBom(content: string): string {
  return content.startsWith(BOM) ? content.slice(1) : content
}

/** The text of an editor over `fileText`, with the BOM that the file starts with put back. */
export function keepFileBom(fileText: string, editorText: string): string {
  return fileText.startsWith(BOM) ? `${BOM}${editorText}` : editorText
}
