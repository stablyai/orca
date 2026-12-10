// Main-process and renderer CDP telemetry probes for the large-profile perf rig.

/** Installs a lightweight main-process telemetry probe via the Node inspector. */
export async function installMainTelemetryProbe(mainClient) {
  return mainClient.evalJson(`(() => {
    if (globalThis.__largeProfileMainProbe) return 'already-installed';
    const perfHooks = process.getBuiltinModule('node:perf_hooks');
    const state = {
      delay: perfHooks.monitorEventLoopDelay({ resolution: 10 }),
      stalls50: 0,
      stalls100: 0,
      stalls500: 0,
      maxGapMs: 0,
      totalStalledMs: 0,
      cpuStart: process.cpuUsage(),
      wallStart: performance.now(),
      ipcOut: new Map(),
      ipcIn: new Map(),
      fallbackBaseline: null
    };
    state.delay.enable();
    const TICK = 50;
    let expected = performance.now() + TICK;
    const ticker = setInterval(() => {
      const now = performance.now();
      const late = now - expected;
      expected = now + TICK;
      if (late > 50) {
        state.stalls50 += 1;
        state.totalStalledMs += late;
      }
      if (late > 100) state.stalls100 += 1;
      if (late > 500) state.stalls500 += 1;
      if (late > state.maxGapMs) state.maxGapMs = late;
    }, TICK);
    ticker.unref?.();

    const bump = (map, ch, bytes) => {
      const row = map.get(ch) ?? { n: 0, bytes: 0 };
      row.n += 1;
      row.bytes += bytes;
      map.set(ch, row);
    };

    try {
      const electron = process.mainModule?.require?.('electron') ?? require('electron');
      const { app, ipcMain, webContents } = electron;
      const wrapContents = (wc) => {
        if (!wc || wc.__lpWrapped) return;
        wc.__lpWrapped = true;
        const origSend = wc.send.bind(wc);
        wc.send = (ch, ...args) => {
          let bytes = 0;
          try { bytes = JSON.stringify(args)?.length ?? 0 } catch {}
          bump(state.ipcOut, ch, bytes);
          return origSend(ch, ...args);
        };
        const onIn = (_ev, ch, ...args) => {
          let bytes = 0;
          try { bytes = JSON.stringify(args)?.length ?? 0 } catch {}
          bump(state.ipcIn, ch, bytes);
        };
        wc.on('ipc-message', onIn);
        wc.on('ipc-message-sync', onIn);
      };
      for (const wc of webContents.getAllWebContents()) wrapContents(wc);
      app.on('web-contents-created', (_ev, wc) => wrapContents(wc));
      const handlers = ipcMain._invokeHandlers;
      if (handlers instanceof Map) {
        const wrapH = (ch, fn) => {
          if (fn.__lpWrapped) return fn;
          const wrapped = (ev, ...args) => {
            let bytes = 0;
            try { bytes = JSON.stringify(args)?.length ?? 0 } catch {}
            bump(state.ipcIn, ch, bytes);
            return fn(ev, ...args);
          };
          wrapped.__lpWrapped = true;
          return wrapped;
        };
        for (const [ch, fn] of handlers) handlers.set(ch, wrapH(ch, fn));
        const origSet = handlers.set.bind(handlers);
        handlers.set = (ch, fn) => origSet(ch, wrapH(ch, fn));
      }
    } catch {}

    globalThis.__largeProfileMainProbe = {
      reset() {
        state.stalls50 = 0;
        state.stalls100 = 0;
        state.stalls500 = 0;
        state.maxGapMs = 0;
        state.totalStalledMs = 0;
        expected = performance.now() + TICK;
        state.delay.reset();
        state.cpuStart = process.cpuUsage();
        state.wallStart = performance.now();
        state.ipcOut.clear();
        state.ipcIn.clear();
        state.fallbackBaseline = globalThis.__orcaLayoutFallbacks?.snapshot?.() ?? null;
      },
      snapshot() {
        const wallMs = Math.max(1, performance.now() - state.wallStart);
        const cpu = process.cpuUsage(state.cpuStart);
        const cpuMs = (cpu.user + cpu.system) / 1000;
        const mem = process.memoryUsage();
        const v8Mod = process.getBuiltinModule('node:v8');
        const heapStats = typeof v8Mod?.getHeapStatistics === 'function' ? v8Mod.getHeapStatistics() : { heap_size_limit: 0 };
        const spaces = typeof v8Mod?.getHeapSpaceStatistics === 'function'
          ? Object.fromEntries(
              v8Mod.getHeapSpaceStatistics().map((s) => [s.space_name, Math.round(s.space_used_size / 1048576)])
            )
          : {};
        const top = (m) => Object.fromEntries([...m.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 15));
        const sum = (m, k) => [...m.values()].reduce((a, r) => a + r[k], 0);
        const fb = globalThis.__orcaLayoutFallbacks;
        const layoutFallbacks = fb ? fb.diff(state.fallbackBaseline) : {};
        const layoutFallbackTotal = Object.values(layoutFallbacks).reduce((a, n) => a + n, 0);
        return {
          wallMs: Math.round(wallMs),
          mainCpuMs: Math.round(cpuMs),
          mainCpuPct: Math.round((cpuMs / wallMs) * 1000) / 10,
          stalls50: state.stalls50,
          stalls100: state.stalls100,
          stalls500: state.stalls500,
          maxGapMs: Math.round(state.maxGapMs),
          totalStalledMs: Math.round(state.totalStalledMs),
          loopDelayP50Ms: Math.round(state.delay.percentile(50) / 1e6),
          loopDelayP99Ms: Math.round(state.delay.percentile(99) / 1e6),
          loopDelayMaxMs: Math.round(Math.max(0, state.delay.max || 0) / 1e6),
          heapUsedMb: Math.round(mem.heapUsed / 1048576),
          heapTotalMb: Math.round(mem.heapTotal / 1048576),
          externalMb: Math.round(mem.external / 1048576),
          rssMb: Math.round(mem.rss / 1048576),
          oldSpaceMb: spaces.old_space ?? null,
          largeObjectMb: spaces.large_object_space ?? null,
          heapLimitMb: Math.round(heapStats.heap_size_limit / 1048576),
          ipcOutCount: sum(state.ipcOut, 'n'),
          ipcOutBytes: sum(state.ipcOut, 'bytes'),
          ipcInCount: sum(state.ipcIn, 'n'),
          ipcInBytes: sum(state.ipcIn, 'bytes'),
          topIpcOut: top(state.ipcOut),
          topIpcIn: top(state.ipcIn),
          layoutFallbackTotal,
          layoutFallbacks
        };
      }
    };
    return 'installed';
  })()`)
}

/** Installs renderer long-task, long-frame, and Performance.getMetrics probes over CDP. */
export async function installRendererTelemetryProbe(rendererClient) {
  await rendererClient.send('Performance.enable')
  await rendererClient.evalJson(`(() => {
    if (globalThis.__largeProfileRendererProbe) return 'already-installed';
    const state = {
      longTasks: 0,
      longTaskMs: 0,
      longTaskMaxMs: 0,
      longFrames50: 0,
      longFrames100: 0,
      maxFrameMs: 0,
      frameCount: 0,
      rafId: null,
      lastFrameAt: 0,
      fallbackBaseline: null
    };
    const ltObs = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        state.longTasks += 1;
        state.longTaskMs += e.duration;
        if (e.duration > state.longTaskMaxMs) state.longTaskMaxMs = e.duration;
      }
    });
    ltObs.observe({ type: 'longtask', buffered: false });

    const tick = (ts) => {
      if (state.lastFrameAt > 0) {
        const dt = ts - state.lastFrameAt;
        if (dt > 50) state.longFrames50 += 1;
        if (dt > 100) state.longFrames100 += 1;
        if (dt > state.maxFrameMs) state.maxFrameMs = dt;
      }
      state.lastFrameAt = ts;
      state.frameCount += 1;
      state.rafId = requestAnimationFrame(tick);
    };
    state.rafId = requestAnimationFrame(tick);

    globalThis.__largeProfileRendererProbe = {
      reset() {
        state.longTasks = 0;
        state.longTaskMs = 0;
        state.longTaskMaxMs = 0;
        state.longFrames50 = 0;
        state.longFrames100 = 0;
        state.maxFrameMs = 0;
        state.frameCount = 0;
        state.lastFrameAt = 0;
        state.fallbackBaseline = globalThis.__orcaLayoutFallbacks?.snapshot?.() ?? null;
      },
      snapshot() {
        const fb = globalThis.__orcaLayoutFallbacks;
        const layoutFallbacks = fb ? fb.diff(state.fallbackBaseline) : {};
        const layoutFallbackTotal = Object.values(layoutFallbacks).reduce((a, n) => a + n, 0);
        return {
          longTasks: state.longTasks,
          longTaskMs: Math.round(state.longTaskMs),
          longTaskMaxMs: Math.round(state.longTaskMaxMs),
          longFrames50: state.longFrames50,
          longFrames100: state.longFrames100,
          maxFrameMs: Math.round(state.maxFrameMs),
          frameCount: state.frameCount,
          layoutFallbackTotal,
          layoutFallbacks
        };
      }
    };
    return 'installed';
  })()`)

  const readMetrics = async () => {
    const [{ metrics }, heap] = await Promise.all([
      rendererClient.send('Performance.getMetrics'),
      rendererClient.send('Runtime.getHeapUsage')
    ])
    const map = new Map(metrics.map((m) => [m.name, m.value]))
    return {
      taskDurationMs: (map.get('TaskDuration') ?? 0) * 1000,
      scriptDurationMs: (map.get('ScriptDuration') ?? 0) * 1000,
      layoutDurationMs: (map.get('LayoutDuration') ?? 0) * 1000,
      recalcStyleDurationMs: (map.get('RecalcStyleDuration') ?? 0) * 1000,
      nodes: map.get('Nodes') ?? 0,
      jsEventListeners: map.get('JSEventListeners') ?? 0,
      heapUsedMb: Math.round((heap.usedSize ?? 0) / 1048576),
      heapTotalMb: Math.round((heap.totalSize ?? 0) / 1048576)
    }
  }

  let base = await readMetrics()
  let wallStart = Date.now()
  return {
    async reset() {
      await rendererClient.evalJson('globalThis.__largeProfileRendererProbe.reset()')
      base = await readMetrics()
      wallStart = Date.now()
    },
    async snapshot() {
      const [counters, now] = await Promise.all([
        rendererClient.evalJson('globalThis.__largeProfileRendererProbe.snapshot()'),
        readMetrics()
      ])
      const wallMs = Math.max(1, Date.now() - wallStart)
      const taskDurationMs = Math.max(0, Math.round(now.taskDurationMs - base.taskDurationMs))
      return {
        ...counters,
        wallMs,
        taskDurationMs,
        rendererBusyPct: Math.round((taskDurationMs / wallMs) * 1000) / 10,
        scriptDurationMs: Math.max(0, Math.round(now.scriptDurationMs - base.scriptDurationMs)),
        layoutDurationMs: Math.max(0, Math.round(now.layoutDurationMs - base.layoutDurationMs)),
        recalcStyleDurationMs: Math.max(
          0,
          Math.round(now.recalcStyleDurationMs - base.recalcStyleDurationMs)
        ),
        domNodes: now.nodes,
        jsEventListeners: now.jsEventListeners,
        heapUsedMb: now.heapUsedMb,
        heapTotalMb: now.heapTotalMb
      }
    }
  }
}
