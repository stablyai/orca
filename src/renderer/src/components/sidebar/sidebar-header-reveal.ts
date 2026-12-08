/**
 * Hides a sidebar section header control until its header row (SidebarSectionHeader's
 * `group/sidebar-header`) is hovered or the control holds focus. Hovering an area marked
 * `data-sidebar-header-reveal-exempt` (around the activity bell) doesn't count as header hover,
 * and the reveal delay keeps a pointer passing through to that area from flashing the controls.
 * Why: opacity only (no pointer-events toggle) so slots keep their width and stay clickable
 * for keyboard and automation; touch devices without hover always see them.
 * Pin a control while its menu or panel is open with `can-hover:opacity-100`.
 */
export const SIDEBAR_HEADER_REVEAL_ON_HOVER_CLASS =
  'transition-opacity can-hover:opacity-0 can-hover:sidebar-header-hover:opacity-100 can-hover:sidebar-header-hover:delay-150 can-hover:focus-within:opacity-100'

/** Marks a fold control pinned visible (e.g. a tour points at it); its fold partner follows. */
export const SIDEBAR_HEADER_FOLD_PIN_ATTRIBUTE = 'data-sidebar-fold-pinned'

/**
 * The fold chevron and collapse-all share one trigger so they always show together:
 * header hover, keyboard focus anywhere in the header, or either one being pinned.
 */
export const SIDEBAR_HEADER_FOLD_REVEAL_CLASS =
  'can-hover:opacity-0 can-hover:sidebar-header-hover:opacity-100 can-hover:sidebar-header-hover:delay-150 can-hover:group-has-[:focus-visible]/sidebar-header:opacity-100 can-hover:group-has-[[data-sidebar-fold-pinned]]/sidebar-header:opacity-100'
