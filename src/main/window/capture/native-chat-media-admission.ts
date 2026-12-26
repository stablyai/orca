// One admission for all notes media work in this process: a video frame read from the screen and
// a drawn notes image checked and saved never run at the same time, across every window and chat.
// Each holds its own bounded budget (the frame capture plan's peak, or one notes PNG and its
// bounded decode), so what this process holds for notes at once is the larger of the two, not
// their sum.

let admitted: Promise<unknown> = Promise.resolve()

/** Runs `work` after every earlier notes capture or save has finished. */
export function admitNativeChatMediaWork<T>(work: () => Promise<T>): Promise<T> {
  const run = admitted.then(work)
  admitted = run.catch(() => undefined)
  return run
}
