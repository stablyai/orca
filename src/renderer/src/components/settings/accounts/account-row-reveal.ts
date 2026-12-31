/** Hidden until the account row is pointed at, holds keyboard focus or has this control open; touch always shows it. */
export const ACCOUNT_ROW_REVEAL_CLASS =
  'transition-opacity duration-150 motion-reduce:transition-none can-hover:pointer-events-none can-hover:opacity-0 can-hover:group-hover/account-card:pointer-events-auto can-hover:group-hover/account-card:opacity-100 can-hover:group-has-[:focus-visible]/account-card:pointer-events-auto can-hover:group-has-[:focus-visible]/account-card:opacity-100 can-hover:has-[[aria-expanded=true],[aria-busy=true]]:pointer-events-auto can-hover:has-[[aria-expanded=true],[aria-busy=true]]:opacity-100'

/** The same for a control on a provider's own row. */
export const PROVIDER_ROW_REVEAL_CLASS =
  'transition-opacity duration-150 motion-reduce:transition-none can-hover:pointer-events-none can-hover:opacity-0 can-hover:group-hover/provider:pointer-events-auto can-hover:group-hover/provider:opacity-100 can-hover:group-has-[:focus-visible]/provider:pointer-events-auto can-hover:group-has-[:focus-visible]/provider:opacity-100 can-hover:has-[[aria-expanded=true]]:pointer-events-auto can-hover:has-[[aria-expanded=true]]:opacity-100'
