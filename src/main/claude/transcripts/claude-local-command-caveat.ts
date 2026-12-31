export const LOCAL_COMMAND_CAVEAT_OPEN = '<local-command-caveat>'

export function isLocalCommandCaveatRow(row: Record<string, unknown>): boolean {
  return (
    row.isMeta === true &&
    typeof row.message === 'object' &&
    row.message !== null &&
    'content' in row.message &&
    typeof row.message.content === 'string' &&
    row.message.content.startsWith(LOCAL_COMMAND_CAVEAT_OPEN)
  )
}
