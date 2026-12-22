// Native tab commands arrive over IPC without a keyboard event target.
export function blocksWorkspaceTabShortcut(target?: EventTarget | null): boolean {
  const element = target && target instanceof Element ? target : globalThis.document?.activeElement
  return !!(
    element?.hasAttribute('data-pane-activation-guard') ||
    element?.closest('[data-inactive-chat-header], [data-shortcut-recorder-active]')
  )
}
