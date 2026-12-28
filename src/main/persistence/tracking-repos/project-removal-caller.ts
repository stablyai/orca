/** Who asked for a removal, as recorded in the `project.removed` trace span. */
export type ProjectRemovalCaller = 'window' | 'rpc' | 'cli' | 'automatic'
