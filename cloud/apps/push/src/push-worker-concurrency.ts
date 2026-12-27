// A delivery holds its slot for the claim, the provider call and the save, but a database connection
// only for the first and last; database concurrency is bounded separately. Four instances of twelve
// fell behind at 300 sends/s in load tests.
export const WORKER_DRAINS = 24
