/** Who asked for a removal, for the `project.removed` trace span; `window` includes the window's own cleanup. */
export type ProjectRemovalCaller = 'window' | 'rpc' | 'cli' | 'automatic'
