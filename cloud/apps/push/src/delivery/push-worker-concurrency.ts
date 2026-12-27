// A delivery holds its slot for the claim, the provider call and the save, but a database connection
// only for the first and last; database concurrency is bounded separately.
export const WORKER_DRAINS = 24
