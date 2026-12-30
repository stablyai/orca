/** Passive activation reveals keep a folded bot's chat list folded; explicit reveals may unfold it. */
export function preservesBotFoldsOnReveal(
  detail:
    | { readonly highlight?: boolean; readonly target?: { readonly keyboardBotEntryKey?: string } }
    | undefined
): boolean {
  return Boolean(detail?.target?.keyboardBotEntryKey) || detail?.highlight === false
}

/** Keep the original identity when folds are preserved so a row-only plan cannot drop a chat key. */
export function botRevealSourceTarget<T>(
  detail:
    | { readonly highlight?: boolean; readonly target?: { readonly keyboardBotEntryKey?: string } }
    | undefined,
  target: T,
  plannedTarget: T
): T {
  return preservesBotFoldsOnReveal(detail) ? target : plannedTarget
}
