// A turn's Idle can reach the TUI before its end event or before session data shows the failure.
export function getTuiTurnVerdictHoldSource(): string[] {
  return String.raw`
const TUI_VERDICT_WAIT_MS = 2000;
const TUI_VERDICT_ROOTS_MAX = 32;

// Holds Idle until it can carry the turn's verdict, at most TUI_VERDICT_WAIT_MS after the root stopped.
function createTurnVerdictHold(running) {
  const awaiting = new Map();
  return {
    observe(type, root, error) {
      const wait = awaiting.get(root);
      if (type === "session.execution.started") {
        awaiting.delete(root);
        awaiting.set(root, { heldAt: 0, failed: "" });
        if (awaiting.size > TUI_VERDICT_ROOTS_MAX) awaiting.delete(awaiting.keys().next().value);
      } else if (type === "session.execution.failed" && wait) {
        wait.failed = (typeof error?.type === "string" && error.type) || "UnknownError";
      } else if (type === "session.execution.succeeded" || type === "session.execution.interrupted") {
        awaiting.delete(root);
      }
    },
    // A new root can be idle before memory names it, so any stopped root awaiting its verdict holds Idle.
    // Every stopped root's clock starts now, so several never stretch the wait past TUI_VERDICT_WAIT_MS.
    holds(level) {
      let hold = false;
      for (const [root, wait] of awaiting) {
        if (running(root)) continue;
        if (wait.failed && level.root === root && level.rootFields.root_turn_error_name === wait.failed) {
          awaiting.delete(root);
          continue;
        }
        wait.heldAt ||= Date.now();
        if (Date.now() - wait.heldAt < TUI_VERDICT_WAIT_MS) hold = true;
        else awaiting.delete(root);
      }
      return hold;
    },
  };
}
`.split('\n')
}
