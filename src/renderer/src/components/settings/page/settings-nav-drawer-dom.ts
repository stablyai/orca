/** Compact Settings owns an open drawer's Escape and every repeat from the same held key. */
export function compactSettingsOwnsEscape(event: Pick<KeyboardEvent, 'repeat'>): boolean {
  const shell = document.querySelector('.settings-view-shell[data-compact]')
  return shell !== null && (event.repeat || shell.hasAttribute('data-settings-nav-open'))
}
