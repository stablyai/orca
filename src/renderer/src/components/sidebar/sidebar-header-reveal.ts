/**
 * Hides a sidebar section header control until its header row (SidebarSectionHeader's
 * `group/sidebar-header`) is hovered or the control holds keyboard focus.
 * Why: `:focus-visible`, not `focus-within`; a menu closed with the mouse returns focus to its button.
 * Why: opacity only (no pointer-events toggle) so slots keep their width and stay clickable
 * for keyboard and automation; touch devices without hover always see them.
 * Pin a control while its menu or panel is open with `can-hover:opacity-100`.
 * The "Always show sidebar header buttons" setting pins every control of the header.
 */
export const SIDEBAR_HEADER_REVEAL_ON_HOVER_CLASS =
  'transition-opacity duration-200 ease-out motion-reduce:transition-none can-hover:opacity-0 can-hover:group-hover/sidebar-header:opacity-100 can-hover:group-hover/sidebar-header:duration-300 can-hover:has-[:focus-visible]:opacity-100 can-hover:group-data-[sidebar-controls-pinned]/sidebar-header:opacity-100'

/** Marks a fold control pinned visible (e.g. a tour points at it); its fold partner follows. */
export const SIDEBAR_HEADER_FOLD_PIN_ATTRIBUTE = 'data-sidebar-fold-pinned'

/**
 * The fold chevron and collapse-all share one trigger so they always show together:
 * header hover, keyboard focus anywhere in the header, or either one being pinned.
 */
export const SIDEBAR_HEADER_FOLD_REVEAL_CLASS =
  'can-hover:opacity-0 can-hover:group-hover/sidebar-header:opacity-100 can-hover:group-has-[:focus-visible]/sidebar-header:opacity-100 can-hover:group-has-[[data-sidebar-fold-pinned]]/sidebar-header:opacity-100 can-hover:group-data-[sidebar-controls-pinned]/sidebar-header:opacity-100'
