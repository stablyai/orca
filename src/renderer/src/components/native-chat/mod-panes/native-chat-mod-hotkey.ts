/** Spread on a mod's Button: the key that presses it while its site holds the keyboard. */
export function modHotkeyAttributes(
  hotkey: string | null,
  plugin: string | undefined
): Record<string, string> {
  return hotkey === null || plugin === undefined
    ? {}
    : { 'data-mod-hotkey': hotkey, 'data-mod-plugin': plugin }
}

/** Presses the Button a typed key names. Two of one plugin on a key: the later; two plugins: neither. */
export function pressModHotkey(event: React.KeyboardEvent<HTMLElement>): void {
  const { target, key } = event
  if (
    event.defaultPrevented ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    key.length !== 1 ||
    key === ' ' ||
    !(target instanceof HTMLElement) ||
    target.closest('input, textarea, [contenteditable="true"], [role="combobox"]')
  ) {
    return
  }
  const named = [
    ...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-mod-hotkey]')
  ].filter(
    (button) =>
      button.dataset.modHotkey === key.toLowerCase() &&
      !button.disabled &&
      !button.closest('[inert]')
  )
  if (named.length > 0 && new Set(named.map((button) => button.dataset.modPlugin)).size === 1) {
    event.preventDefault()
    named.at(-1)?.click()
  }
}
