/**
 * Hides a sidebar section header control until its header row (SidebarSectionHeader's
 * `group/sidebar-header`) is hovered or the control holds focus.
 * Why: opacity only (no pointer-events toggle) so slots keep their width and stay clickable
 * for keyboard and automation; touch devices without hover always see them.
 * Pin a control while its menu or panel is open with `can-hover:opacity-100`.
 */
export const SIDEBAR_HEADER_REVEAL_ON_HOVER_CLASS =
  'transition-opacity can-hover:opacity-0 can-hover:group-hover/sidebar-header:opacity-100 can-hover:focus-within:opacity-100'
