// OpenCode's plugins.ready() awaits TUI setup before it mounts the home composer that submits --prompt.
export function getOpenCode2LaunchModelSource(): string[] {
  return String.raw`
const TUI_LAUNCH_MODEL_WAIT_MS = 10000;
const TUI_LAUNCH_MODEL_POLL_MS = 100;
const TUI_LAUNCH_MODEL = /^([^/#]+)\/([^#]+)(?:#([^#]+))?$/;
// A monotonic clock, so a wall clock set back never stretches the wait.
const tuiLaunchModelNow = () => globalThis.performance?.now?.() ?? Date.now();

// Until a remote provider's catalog lists the launch model, OpenCode would start the session on a fallback.
async function waitForLaunchModel(models) {
  const requested = TUI_LAUNCH_MODEL.exec(process.env.ORCA_OPENCODE_LAUNCH_MODEL || "");
  // OpenCode keeps a config model verbatim: inner spaces can match a custom ID, blank or padded parts never do.
  if (!requested || requested.some((part) => part !== undefined && part.trim() !== part)) return;
  if (typeof models?.sync !== "function" || typeof models.list !== "function") return;
  const listed = () => {
    try {
      return (models.list() || []).some((model) => model?.providerID === requested[1] && model.id === requested[2]);
    } catch {
      return false;
    }
  };
  const deadline = tuiLaunchModelNow() + TUI_LAUNCH_MODEL_WAIT_MS;
  let syncing = false;
  // The cached list answers first, so a slow or failing sync never delays a model it already lists.
  while (!listed()) {
    const remaining = deadline - tuiLaunchModelNow();
    if (remaining <= 0) return;
    const pause = new Promise((resolve) => setTimeout(() => resolve(false), Math.min(TUI_LAUNCH_MODEL_POLL_MS, remaining)));
    if (!syncing) {
      syncing = true;
      // A loaded catalog refetches after model.updated invalidates it, so repeated syncs stay cheap.
      const synced = Promise.resolve().then(() => models.sync()).catch(() => {}).then(() => { syncing = false; return listed(); });
      if (await Promise.race([pause, synced])) return;
    }
    await pause;
  }
}
`.split('\n')
}
