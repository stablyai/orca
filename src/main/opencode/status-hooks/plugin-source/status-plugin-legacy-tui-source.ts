export function getLegacyOpenCodeTuiSource(): string[] {
  return String.raw`
// Orca puts server.js here only where OpenCode 1.x would wait for npm; 1.x skips it, so this copy reports.
function replacesServerPlugin(existsSync) {
  const file = "orca-" + ORCA_STATUS_AGENT + "-status.js";
  const overlay = process.env.OPENCODE_CONFIG_DIR;
  return existsSync(new URL("./server.js", import.meta.url)) && !existsSync(new URL("../" + file, import.meta.url)) && !(overlay && existsSync(overlay + "/plugins/" + file));
}

async function setupLegacyOpenCodeTui(api) {
  const noop = async () => {};
  if (!process.env.ORCA_PANE_KEY) return noop;
  if (!/^1\./.test(String(api?.app?.version || ""))) return noop;
  const session = api.state?.session;
  if (typeof session?.status !== "function" || typeof api.event?.on !== "function") return noop;
  reportingOpenCodeTui = true;
  // OpenCode before 1.14.49 has no session.get here; learn parents from events, and ask the server once per unseen session.
  const hasSessionGet = typeof session.get === "function";
  const learned = new Map();
  const getSession = (id) => {
    if (hasSessionGet) return session.get(id);
    if (!learned.has(id)) {
      learned.set(id, undefined);
      void resolveRootSessionID(api.client, id).then((rootID) => {
        if (rootID && !learned.get(id)) learned.set(id, rootID === id ? { id } : { id, parentID: rootID });
      });
    }
    return learned.get(id);
  };
  const root = (id) => {
    const visited = [];
    let current = id;
    while (visited.length < MAX_SESSION_ANCESTRY_DEPTH && !visited.includes(current)) {
      visited.push(current);
      const info = getSession(current);
      // A child session must not pass for a root while its parent is unknown.
      if (!info && !hasSessionGet) return undefined;
      const parent = info?.parentID;
      if (!parent) {
        for (const member of visited) rememberSessionRoot(member, current);
        return current;
      }
      current = parent;
    }
    return undefined;
  };
  const eventTypes = ["session.created", ...(hasSessionGet ? [] : ["session.updated"]), "session.deleted", "session.status", "session.idle", "session.error", "message.updated", "message.part.updated", "permission.asked", "permission.replied", "question.asked", "question.replied", "question.rejected", "server.connected"];
  const ctx = {
    app: api.app,
    legacyOpenCodeTui: true,
    ui: { router: { current: () => {
      const route = api.route.current;
      return route?.name === "session" && root(route.params?.sessionID) ? { type: "session", sessionID: route.params?.sessionID } : { type: "home" };
    } } },
    data: {
      session: {
        get: getSession,
        root,
        family: (id) => [...rootSessionById.keys()].filter((member) => member !== id && root(member) === id),
        status: (id) => {
          const type = session.status(id)?.type;
          return type === "busy" || type === "retry" ? "running" : "idle";
        },
        permission: { list: (id) => session.permission(id) },
        form: { list: (id) => session.question(id) },
      },
      listen: (listener) => {
        const unsubscribers = eventTypes.map((type) => api.event.on(type, (input) => {
          const event = input?.details || input;
          const properties = event?.properties || {};
          const sessionInfo = type.startsWith("session.") ? properties.info : undefined;
          if (sessionInfo?.id && !hasSessionGet) learned.set(sessionInfo.id, sessionInfo);
          const infoSessionID = sessionInfo?.id || properties.info?.sessionID;
          const sessionID = properties.sessionID || infoSessionID || properties.part?.sessionID;
          if (sessionID) root(sessionID);
          if (type === "message.updated") rememberMessageRole(properties.info?.id, properties.info?.role);
          listener({ details: { type, data: { ...properties, sessionID, ...(type === "session.created" ? properties.info : {}) } } });
        }));
        return () => unsubscribers.forEach((unsubscribe) => { if (typeof unsubscribe === "function") unsubscribe(); });
      },
    },
  };
  const isAttached = process.argv.includes("attach");
  const { existsSync } = await import("node:fs");
  let disposed = false;
  let stopReporting;
  let update = Promise.resolve();
  const updateReporter = () => {
    update = update.then(async () => {
      const reports = !disposed && (isAttached || replacesServerPlugin(existsSync));
      if (reports === Boolean(stopReporting)) return;
      const stop = stopReporting;
      stopReporting = reports ? await setupOpenCode2Tui(ctx) : undefined;
      await stop?.();
    });
    return update;
  };
  // OpenCode reloads server plugins after disposing an instance, so the file's current place decides again.
  const unsubscribe = isAttached ? undefined : api.event.on("server.instance.disposed", (event) => {
    if (event?.properties?.directory === api.state.path?.directory) void updateReporter();
  });
  const dispose = () => {
    disposed = true;
    unsubscribe?.();
    return updateReporter();
  };
  api.lifecycle?.onDispose?.(dispose);
  await updateReporter();
  return dispose;
}
`.split('\n')
}
