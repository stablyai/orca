/** The compact drawer's open state is published on the shell root in the same commit; the DOM is the truth. */
export function isSettingsNavDrawerOpen(): boolean {
  return document.querySelector('.settings-view-shell[data-settings-nav-open]') !== null
}
