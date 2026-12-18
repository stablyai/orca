/** A held UI write that must fail instead of looking like a saved folder layout. */
export function heldUiWriteRefusal(args: {
  held: boolean
  appRailIntroSeen: boolean
  hasFolderLayout: boolean
}): 'intro' | 'folders' | null {
  if (!args.held) {
    return null
  }
  if (args.appRailIntroSeen) {
    return 'intro'
  }
  return args.hasFolderLayout ? 'folders' : null
}
