export function unwrapLumoPastedText(text: string): string {
  return text.replace(/<pasted id="([0-9a-fA-F]{8})">\n(.*?)\n<\/pasted id="\1">/gs, '$2')
}
