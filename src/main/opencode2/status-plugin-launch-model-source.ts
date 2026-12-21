export function getOpenCode2LaunchModelSource(): string[] {
  return String.raw`
// TUI setup runs before the composer submits --prompt and pins the first session's model.
async function waitForLaunchModel(ctx) {
  const model = process.env.ORCA_OPENCODE_LAUNCH_MODEL;
  if (!model || ctx.legacyOpenCodeTui || process.argv.at(-2) !== "--prompt") return;
  // Only a new standalone session. Resumes use their own model.
  const flags = process.argv.slice(2, -2);
  if (!flags.includes("--standalone") || flags.some((flag) => flag !== "--standalone" && flag !== "--auto")) return;
  const requested = /^([^/#]+)\/([^#]+)(?:#([^#]+))?$/.exec(model);
  if (!requested || requested.some((part) => part !== undefined && part.trim() !== part)) return;
  const catalog = ctx.data.location;
  if (typeof catalog?.model?.sync !== "function" || typeof ctx.ui.model?.current !== "function") return;

  const selected = () => {
    const current = ctx.ui.model.current();
    return current?.providerID === requested[1] && current.modelID === requested[2];
  };
  if (selected()) return;
  let timer, unsubscribe;
  try {
    await new Promise((resolve) => {
      const check = async () => {
        const ref = ctx.location;
        // Join the current refresh. A model can be listed before the configured agent selects it.
        await Promise.all([
          catalog.model.sync(ref),
          catalog.agent?.sync?.(ref),
          catalog.config?.sync?.(ref)
        ]);
        if (selected()) resolve();
      };
      timer = setTimeout(resolve, 10000);
      unsubscribe = ctx.data.listen(({ details } = {}) => {
        if (details?.type === "model.updated" || details?.type === "agent.updated") {
          void check().catch(resolve);
        }
      });
      void check().catch(resolve);
    });
  } finally {
    clearTimeout(timer);
    unsubscribe?.();
  }
}
`.split('\n')
}
