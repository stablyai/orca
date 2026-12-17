// OpenCode renders its first frame, and submits --prompt, only after TUI plugin setup resolves.
export function getOpenCode2LaunchModelSource(): string[] {
  return String.raw`
const TUI_LAUNCH_MODEL_WAIT_MS = 10000;
const TUI_LAUNCH_MODEL_POLL_MS = 100;
// OpenCode keeps the config model verbatim, so a blank or padded part can never match a listed model.
const TUI_LAUNCH_MODEL = /^([^/#\s]+)\/([^#\s]+)(?:#[^#\s]+)?$/;

// Until a remote provider's catalog lists the launch model, OpenCode would start the session on a fallback.
async function waitForLaunchModel(models) {
  const requested = TUI_LAUNCH_MODEL.exec(process.env.ORCA_OPENCODE_LAUNCH_MODEL || "");
  if (!requested || typeof models?.sync !== "function" || typeof models.list !== "function") return;
  const listed = () => {
    try {
      return (models.list() || []).some((model) => model?.providerID === requested[1] && model.id === requested[2]);
    } catch {
      return false;
    }
  };
  const deadline = Date.now() + TUI_LAUNCH_MODEL_WAIT_MS;
  let syncing = false;
  // The cached list answers first, so a slow or failing sync never delays a model it already lists.
  while (!listed()) {
    const remaining = deadline - Date.now();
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
