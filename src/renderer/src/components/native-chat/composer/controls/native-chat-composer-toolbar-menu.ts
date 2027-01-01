export type ComposerToolbarMenuState = {
  readonly open: boolean
  readonly scope: string
}

export function composerToolbarMenuScope(
  shownChat: string | null | undefined,
  compactInline: boolean
): string {
  return `${shownChat ?? ''}:${compactInline ? 'inline' : 'bar'}`
}

/** Closes and clears stored menu state whenever the chat or inline-toolbar scope changes. */
export function reconcileComposerToolbarMenu(
  menu: ComposerToolbarMenuState,
  scope: string
): { readonly open: boolean; readonly resetState: ComposerToolbarMenuState | null } {
  if (menu.scope === scope) {
    return { open: menu.open, resetState: null }
  }
  return {
    open: false,
    resetState: menu.open ? { open: false, scope } : null
  }
}
