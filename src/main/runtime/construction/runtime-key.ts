declare const runtimeKey: unique symbol

/** Names one runtime in the maps kept per runtime. Only the service has the brand, which exists only in types. */
export type RuntimeKey = { readonly [runtimeKey]: true }
