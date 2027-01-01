/** `thought_<turn>_<step>[_<retry>]_<block>`: some providers open a new block for every delta. */
export function kimiMessageRowId(messageId: string): string {
  return messageId.replace(/((?:^|:)thought_\d+_\d+(?:_\d+)?)_\d+$/, '$1')
}
