// OpenCode renders its first frame, and submits --prompt, only after TUI plugin setup resolves.
export function getOpenCode2LaunchModelSource(): string[] {
  return String.raw`
const TUI_LAUNCH_MODEL_WAIT_MS = 10000;
const TUI_LAUNCH_MODEL_POLL_MS = 100;

// Until a remote provider's catalog lists the launch model, OpenCode would start the session on a fallback.
async function waitForLaunchModel(models) {
  const requested = /^([^/#]+)\/([^#]+)(?:#[^#]+)?$/.exec(process.env.ORCA_OPENCODE_LAUNCH_MODEL || "");
  if (!requested || typeof models?.sync !== "function" || typeof models.list !== "function") return;
  const listed = () => (models.list() || []).some((model) => model?.providerID === requested[1] && model.id === requested[2]);
  let timer;
  const expired = new Promise((resolve) => {
    timer = setTimeout(() => resolve(true), TUI_LAUNCH_MODEL_WAIT_MS);
    if (timer.unref) timer.unref();
  });
  try {
    // A loaded catalog refetches after model.updated invalidates it, so repeated syncs stay cheap.
    while (!(await Promise.race([expired, Promise.resolve().then(() => models.sync()).then(listed).catch(() => false)]))) {
      await new Promise((resolve) => setTimeout(resolve, TUI_LAUNCH_MODEL_POLL_MS));
    }
  } finally {
    clearTimeout(timer);
  }
}
`.split('\n')
}
