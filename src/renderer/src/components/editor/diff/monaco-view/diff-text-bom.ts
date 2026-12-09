const BOM = '﻿'

/** Monaco keeps a leading BOM out of the text it reports, and out of the text it compares to, so a BOM pushed in as text lands in the file twice. */
export function withoutBom(content: string): string {
  return content.startsWith(BOM) ? content.slice(1) : content
}

/** The text of an editor over `fileText`, with the BOM that the file starts with put back. */
export function keepFileBom(fileText: string, editorText: string): string {
  return fileText.startsWith(BOM) ? `${BOM}${editorText}` : editorText
}
