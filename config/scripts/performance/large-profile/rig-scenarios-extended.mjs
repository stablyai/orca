// Extended interactive scenarios for the large-profile perf rig:
// rapid workspace switching, pane split/close/reorder, and real agent-resume wave.
import { waitForLocalWorktrees } from './rig-scenarios.mjs'

/** Rapidly switches across 50 workspaces with only a single rAF between switches. */
export async function runScenarioRapidWorkspaceSwitch(app) {
  await waitForLocalWorktrees(app)
  return app.rendererClient.evalJson(
    `(async () => {
      const store = window.__store;
      const state = store.getState();
      const allWts = Object.values(state.worktreesByRepo ?? {}).flat().filter((w) => w && w.id);
      const localWts = allWts.filter((w) => !w.hostId || w.hostId === 'local');
      const remoteWts = allWts.filter((w) => w.hostId && w.hostId !== 'local');
      const pool = [...localWts.slice(0, 42), ...remoteWts.slice(0, 8)];
      if (pool.length < 2) return { skipped: true, count: pool.length };
      const targets = [];
      for (let i = 0; i < 50; i += 1) {
        targets.push(pool[i % pool.length]);
      }
      const latenciesMs = [];
      const tAll = performance.now();
      for (const wt of targets) {
        const t0 = performance.now();
        store.getState().setActiveWorktree(wt.id);
        await new Promise((r) => requestAnimationFrame(r));
        latenciesMs.push(Math.round((performance.now() - t0) * 10) / 10);
      }
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      await new Promise((r) => setTimeout(r, 300));
      const totalLoopMs = Math.round(performance.now() - tAll);
      latenciesMs.sort((a, b) => a - b);
      return {
        switches: targets.length,
        uniqueTargets: pool.length,
        totalLoopMs,
        p50Ms: latenciesMs[Math.floor(latenciesMs.length * 0.5)] ?? 0,
        p95Ms: latenciesMs[Math.min(latenciesMs.length - 1, Math.floor(latenciesMs.length * 0.95))] ?? 0,
        maxMs: latenciesMs[latenciesMs.length - 1] ?? 0
      };
    })()`,
    { timeoutMs: 60_000 }
  )
}

/**
 * 3 rounds of splitting to 4+ panes, reordering panes (movePane + equalize), and closing back to start.
 * Uses explicit layoutOwner selection (never error-text matching):
 * - layoutOwner='main': layout.apply RPCs for split/move/equalize and real executeClosePane user close
 *   path so main's frame reconciles and unmounts closed panes between rounds.
 * - layoutOwner='window': real PaneManager user paths (orca-split-terminal-pane, PaneManager.movePane,
 *   PaneManager.equalizePaneSizes, orca-close-terminal-pane) so switch-off mounts real xterm/WebGL panes.
 * Both paths measure action-to-drawn identically (action -> DOM settled -> 2 rAFs).
 */
export async function runScenarioPaneSplitCloseReorder(app, { layoutOwner = 'main' } = {}) {
  await waitForLocalWorktrees(app)
  const useMainLayout = layoutOwner === 'main'
  return app.rendererClient.evalJson(
    `(async () => {
      const store = window.__store;
      const useMainLayout = ${JSON.stringify(useMainLayout)};
      const mode = useMainLayout ? 'layout-apply' : 'pane-manager-switch-off';
      const round1 = (ms) => Math.round(ms * 10) / 10;
      const s0 = store.getState();
      const localWts = Object.values(s0.worktreesByRepo ?? {})
        .flat()
        .filter((w) => w && (!w.hostId || w.hostId === 'local') && (s0.tabsByWorktree?.[w.id]?.length ?? 0) > 0);
      const wt = localWts[0] ?? null;
      const wtId = wt?.id || s0.activeWorktreeId || Object.keys(s0.tabsByWorktree ?? {})[0];
      if (!wtId) return { skipped: true, mode, reason: 'no local worktree' };
      store.getState().setActiveWorktree(wtId);
      const waitPaint = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      await waitPaint();
      await new Promise((r) => setTimeout(r, 150));

      const st0 = store.getState();
      const tabsNow = st0.tabsByWorktree?.[wtId] ?? [];
      const activeTabId = st0.activeTabIdByWorktree?.[wtId];
      const tab =
        tabsNow.find((t) => t.id === activeTabId && st0.terminalLayoutsByTabId?.[t.id]?.activeLeafId) ??
        tabsNow.find((t) => st0.terminalLayoutsByTabId?.[t.id]?.activeLeafId) ??
        tabsNow[0];
      const baseLeafId = tab ? st0.terminalLayoutsByTabId?.[tab.id]?.activeLeafId : null;
      if (!tab || !baseLeafId) return { skipped: true, mode, reason: 'no terminal tab/leaf' };
      if (st0.activeTabIdByWorktree?.[wtId] !== tab.id) {
        store.getState().setActiveTab?.(tab.id);
        await waitPaint();
      }

      const getTabRoot = () =>
        document.querySelector('.terminal-pane-root[data-terminal-tab-id="' + CSS.escape(tab.id) + '"]');
      const getController = () => {
        const root = getTabRoot();
        if (!root) return null;
        const fiberKey = Object.keys(root).find((k) => k.startsWith('__reactFiber$'));
        let fiber = fiberKey ? root[fiberKey] : null;
        for (let depth = 0; fiber && depth < 12; depth += 1) {
          const ctrl = fiber.memoizedProps?.controller;
          if (ctrl && ctrl.managerRef && typeof ctrl.executeClosePane === 'function') {
            return ctrl;
          }
          fiber = fiber.return;
        }
        return null;
      };
      const getManager = () =>
        window.__paneManagers?.get(tab.id) ?? getController()?.managerRef?.current ?? null;

      const mountDeadline = Date.now() + 10_000;
      while (Date.now() < mountDeadline) {
        const root = getTabRoot();
        const mgr = getManager();
        if (root && mgr && mgr.getPanes().length > 0 && (!useMainLayout || getController())) {
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      if (!getTabRoot() || !getManager() || (useMainLayout && !getController())) {
        return { skipped: true, mode, reason: 'terminal pane manager not mounted' };
      }

      const waitForLeafPresence = (leafId, present, timeoutMs = 5_000) => {
        const selector = '.pane[data-leaf-id="' + CSS.escape(leafId) + '"]';
        const check = () => {
          const root = getTabRoot();
          return Boolean(root?.querySelector(selector)) === present;
        };
        if (check()) return Promise.resolve(true);
        return new Promise((resolve) => {
          let done = false;
          const finish = (ok) => {
            if (done) return;
            done = true;
            obs.disconnect();
            clearTimeout(timer);
            resolve(ok);
          };
          const obs = new MutationObserver(() => {
            if (check()) finish(true);
          });
          const root = getTabRoot() ?? document.body;
          obs.observe(root, { childList: true, subtree: true });
          const timer = setTimeout(() => finish(check()), timeoutMs);
        });
      };

      const countDomPanes = () => getTabRoot()?.querySelectorAll('.pane[data-leaf-id]').length ?? 0;
      const countWebglPanes = () => {
        const mgr = getManager();
        if (!mgr) return 0;
        return mgr.getPanes().filter((p) => mgr.hasWebglRenderer(p.id)).length;
      };
      const pickCurLeaf = () => {
        const mgr = getManager();
        const fromStore = store.getState().terminalLayoutsByTabId?.[tab.id]?.activeLeafId;
        if (fromStore && mgr?.getNumericIdForLeaf(fromStore) !== null) return fromStore;
        return mgr?.getActivePane()?.leafId ?? mgr?.getPanes()?.[0]?.leafId ?? baseLeafId;
      };

      const timings = { splitMs: [], movePaneMs: [], equalizeMs: [], reorderMs: [], closeMs: [] };
      const rpcTimings = { splitMs: [], movePaneMs: [], equalizeMs: [], reorderMs: [], closeMs: [] };
      const okCounts = { split: 0, reorder: 0, close: 0 };
      const paneCounts = { initial: countDomPanes(), rounds: [], final: 0 };
      let webglContextsCreated = 0;

      const origGetContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function patchedGetContext(type, ...args) {
        const ctx = origGetContext.call(this, type, ...args);
        if (ctx && (type === 'webgl' || type === 'webgl2')) {
          webglContextsCreated += 1;
        }
        return ctx;
      };

      try {
        if (useMainLayout) {
          const applyLayout = (command) =>
            window.api.runtime.call({
              method: 'layout.apply',
              params: { command: { ...command, workspace: wtId, tabId: tab.id } }
            }).catch((e) => ({ ok: false, error: String(e) }));

          for (let round = 0; round < 3; round += 1) {
            const curLeaf = pickCurLeaf();
            const startCount = countDomPanes();
            const createdLeaves = [];

            let t0 = performance.now();
            const s1 = await applyLayout({ type: 'splitPane', leafId: curLeaf, direction: 'vertical' });
            rpcTimings.splitMs.push(round1(performance.now() - t0));
            const leafB = s1?.result?.result?.leafId;
            if (leafB) {
              const mounted = await waitForLeafPresence(leafB, true);
              if (mounted) {
                createdLeaves.push(leafB);
                okCounts.split += 1;
              }
            }
            await waitPaint();
            timings.splitMs.push(round1(performance.now() - t0));

            t0 = performance.now();
            const s2 = await applyLayout({ type: 'splitPane', leafId: leafB ?? curLeaf, direction: 'horizontal' });
            rpcTimings.splitMs.push(round1(performance.now() - t0));
            const leafC = s2?.result?.result?.leafId;
            if (leafC) {
              const mounted = await waitForLeafPresence(leafC, true);
              if (mounted) {
                createdLeaves.push(leafC);
                okCounts.split += 1;
              }
            }
            await waitPaint();
            timings.splitMs.push(round1(performance.now() - t0));

            t0 = performance.now();
            const s3 = await applyLayout({ type: 'splitPane', leafId: curLeaf, direction: 'horizontal' });
            rpcTimings.splitMs.push(round1(performance.now() - t0));
            const leafD = s3?.result?.result?.leafId;
            if (leafD) {
              const mounted = await waitForLeafPresence(leafD, true);
              if (mounted) {
                createdLeaves.push(leafD);
                okCounts.split += 1;
              }
            }
            await waitPaint();
            timings.splitMs.push(round1(performance.now() - t0));

            const afterSplits = countDomPanes();
            let maxWebglPanes = countWebglPanes();

            if (leafD && leafC && leafB) {
              t0 = performance.now();
              const m1 = await applyLayout({ type: 'movePane', leafId: leafD, targetLeafId: curLeaf, side: 'left' });
              const m1Rpc = round1(performance.now() - t0);
              rpcTimings.movePaneMs.push(m1Rpc);
              rpcTimings.reorderMs.push(m1Rpc);
              if (m1?.ok && m1?.result?.ok !== false) okCounts.reorder += 1;
              await waitPaint();
              const m1Drawn = round1(performance.now() - t0);
              timings.movePaneMs.push(m1Drawn);
              timings.reorderMs.push(m1Drawn);

              t0 = performance.now();
              const m2 = await applyLayout({ type: 'movePane', leafId: leafC, targetLeafId: leafB, side: 'top' });
              const m2Rpc = round1(performance.now() - t0);
              rpcTimings.movePaneMs.push(m2Rpc);
              rpcTimings.reorderMs.push(m2Rpc);
              if (m2?.ok && m2?.result?.ok !== false) okCounts.reorder += 1;
              await waitPaint();
              const m2Drawn = round1(performance.now() - t0);
              timings.movePaneMs.push(m2Drawn);
              timings.reorderMs.push(m2Drawn);

              t0 = performance.now();
              const eq = await applyLayout({ type: 'equalizePanes' });
              const eqRpc = round1(performance.now() - t0);
              rpcTimings.equalizeMs.push(eqRpc);
              rpcTimings.reorderMs.push(eqRpc);
              if (eq?.ok && eq?.result?.ok !== false) okCounts.reorder += 1;
              await waitPaint();
              const eqDrawn = round1(performance.now() - t0);
              timings.equalizeMs.push(eqDrawn);
              timings.reorderMs.push(eqDrawn);
            }

            const afterReorder = countDomPanes();
            maxWebglPanes = Math.max(maxWebglPanes, countWebglPanes());

            // Drive the real user close path (executeClosePane -> expectPaneToClose + closePane RPC)
            // so main's answering frame unmounts each closed pane and terminates its PTY.
            for (const lid of [...createdLeaves].reverse()) {
              const ctrl = getController();
              const mgr = getManager();
              const paneId = mgr?.getNumericIdForLeaf(lid) ?? null;
              if (!ctrl || paneId === null) continue;
              const unmountPromise = waitForLeafPresence(lid, false);
              t0 = performance.now();
              ctrl.executeClosePane(paneId, 'user');
              const unmounted = await unmountPromise;
              rpcTimings.closeMs.push(round1(performance.now() - t0));
              if (unmounted) okCounts.close += 1;
              await waitPaint();
              timings.closeMs.push(round1(performance.now() - t0));
            }
            await new Promise((r) => setTimeout(r, 220));
            paneCounts.rounds.push({
              round,
              start: startCount,
              afterSplits,
              afterReorder,
              afterClose: countDomPanes(),
              maxWebglPanes
            });
          }
        } else {
          // Switch-off path: drive real PaneManager split, move, equalize, and close commands.
          const splitViaCommand = async (sourceLeafId, direction) => {
            const newLeafId = crypto.randomUUID();
            const mountPromise = waitForLeafPresence(newLeafId, true);
            const t0 = performance.now();
            window.dispatchEvent(new CustomEvent('orca-split-terminal-pane', {
              detail: {
                tabId: tab.id,
                worktreeId: wtId,
                sourceLeafId,
                direction,
                newLeafId
              }
            }));
            const mounted = await mountPromise;
            await waitPaint();
            timings.splitMs.push(round1(performance.now() - t0));
            if (mounted) {
              okCounts.split += 1;
              return newLeafId;
            }
            return null;
          };

          for (let round = 0; round < 3; round += 1) {
            const curLeaf = pickCurLeaf();
            const startCount = countDomPanes();
            const createdLeaves = [];

            const leafB = await splitViaCommand(curLeaf, 'vertical');
            if (leafB) createdLeaves.push(leafB);

            const leafC = await splitViaCommand(leafB ?? curLeaf, 'horizontal');
            if (leafC) createdLeaves.push(leafC);

            const leafD = await splitViaCommand(curLeaf, 'horizontal');
            if (leafD) createdLeaves.push(leafD);

            const afterSplits = countDomPanes();
            let maxWebglPanes = countWebglPanes();

            if (leafD && leafC && leafB) {
              const mgr1 = getManager();
              const paneD = mgr1?.getNumericIdForLeaf(leafD) ?? null;
              const paneCur = mgr1?.getNumericIdForLeaf(curLeaf) ?? null;
              if (mgr1 && paneD !== null && paneCur !== null) {
                const rootBefore = JSON.stringify(store.getState().terminalLayoutsByTabId?.[tab.id]?.root ?? null);
                const t0 = performance.now();
                mgr1.movePane(paneD, paneCur, 'left');
                await waitPaint();
                const m1Drawn = round1(performance.now() - t0);
                timings.movePaneMs.push(m1Drawn);
                timings.reorderMs.push(m1Drawn);
                const rootAfter = JSON.stringify(store.getState().terminalLayoutsByTabId?.[tab.id]?.root ?? null);
                if (rootAfter !== rootBefore) okCounts.reorder += 1;
              }

              const mgr2 = getManager();
              const paneC = mgr2?.getNumericIdForLeaf(leafC) ?? null;
              const paneB = mgr2?.getNumericIdForLeaf(leafB) ?? null;
              if (mgr2 && paneC !== null && paneB !== null) {
                const rootBefore = JSON.stringify(store.getState().terminalLayoutsByTabId?.[tab.id]?.root ?? null);
                const t0 = performance.now();
                mgr2.movePane(paneC, paneB, 'top');
                await waitPaint();
                const m2Drawn = round1(performance.now() - t0);
                timings.movePaneMs.push(m2Drawn);
                timings.reorderMs.push(m2Drawn);
                const rootAfter = JSON.stringify(store.getState().terminalLayoutsByTabId?.[tab.id]?.root ?? null);
                if (rootAfter !== rootBefore) okCounts.reorder += 1;
              }

              const mgr3 = getManager();
              if (mgr3) {
                const rootBefore = JSON.stringify(store.getState().terminalLayoutsByTabId?.[tab.id]?.root ?? null);
                const t0 = performance.now();
                mgr3.equalizePaneSizes();
                await waitPaint();
                const eqDrawn = round1(performance.now() - t0);
                timings.equalizeMs.push(eqDrawn);
                timings.reorderMs.push(eqDrawn);
                const rootAfter = JSON.stringify(store.getState().terminalLayoutsByTabId?.[tab.id]?.root ?? null);
                if (rootAfter !== rootBefore) okCounts.reorder += 1;
              }
            }

            const afterReorder = countDomPanes();
            maxWebglPanes = Math.max(maxWebglPanes, countWebglPanes());

            for (const lid of [...createdLeaves].reverse()) {
              const unmountPromise = waitForLeafPresence(lid, false);
              const t0 = performance.now();
              window.dispatchEvent(new CustomEvent('orca-close-terminal-pane', {
                detail: {
                  tabId: tab.id,
                  leafId: lid,
                  lastPaneCloseReason: 'user'
                }
              }));
              const unmounted = await unmountPromise;
              await waitPaint();
              timings.closeMs.push(round1(performance.now() - t0));
              if (unmounted) okCounts.close += 1;
            }
            // Exceeds the 150ms switch-off session-write debounce so saves land inside the scenario.
            await new Promise((r) => setTimeout(r, 220));
            paneCounts.rounds.push({
              round,
              start: startCount,
              afterSplits,
              afterReorder,
              afterClose: countDomPanes(),
              maxWebglPanes
            });
          }
        }
        paneCounts.final = countDomPanes();
      } finally {
        HTMLCanvasElement.prototype.getContext = origGetContext;
      }

      return {
        mode,
        worktreeId: wtId,
        tabId: tab.id,
        okCounts,
        timings,
        rpcTimings,
        paneCounts,
        webglContextsCreated
      };
    })()`,
    { timeoutMs: 60_000 }
  )
}

/**
 * Concurrent agent-resume wave: actually launches 20 sleeping local agent panes (real PTY spawns, NOT recordOnly)
 * against stubbed agent commands (settings.agentCmdOverrides) so no real claude/codex CLIs or API quotas are touched.
 * Both paths use spawnIntent='user-resume' (same TerminalSpawnGate pacing) and the same stop point:
 * all 20 panes bound in terminalLayoutsByTabId, followed by 5 worktree activations, paint,
 * and a symmetrical 300ms persistence settle.
 * - layoutOwner='main': concurrent layout.apply { type: 'wake' } without recordOnly (triggers runLayoutPaneStarts -> daemon PTY spawns with spawnIntent='user-resume').
 * - layoutOwner='window': concurrent window.api.pty.spawn with spawnIntent='user-resume' + layout binding + clearSleepingAgentSession.
 */
export async function runScenarioAgentResumeWave(app, { layoutOwner = 'main' } = {}) {
  await waitForLocalWorktrees(app)
  const useMainLayout = layoutOwner === 'main'
  return app.rendererClient.evalJson(
    `(async () => {
      const store = window.__store;
      const useMainLayout = ${JSON.stringify(useMainLayout)};
      const mode = useMainLayout ? 'layout-apply-wake-launch' : 'pty-spawn-resume-wave';
      const s = store.getState();
      const cmdOverrides = s.settings?.agentCmdOverrides ?? {};
      const localWtById = new Map(
        Object.values(s.worktreesByRepo ?? {})
          .flat()
          .filter((w) => w && (!w.hostId || w.hostId === 'local'))
          .map((w) => [w.id, w])
      );
      const sleeping = Object.values(s.sleepingAgentSessionsByPaneKey ?? {}).filter(
        (rec) => rec && rec.paneKey && rec.tabId && rec.worktreeId && localWtById.has(rec.worktreeId)
      );
      const wave = sleeping.slice(0, 20);
      if (wave.length === 0) return { skipped: true, mode, reason: 'no sleeping local agent sessions' };
      // Refuse to launch if agentCmdOverrides is missing for any target agent (prevents running real CLIs).
      const unstubbed = [...new Set(wave.map((rec) => rec.agent).filter((a) => !cmdOverrides[a]))];
      if (unstubbed.length > 0) {
        throw new Error('Refusing to run agent-resume-wave without agentCmdOverrides for: ' + unstubbed.join(', '));
      }

      const waitPaint = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const countBound = () => {
        const cur = store.getState();
        let bound = 0;
        for (const rec of wave) {
          const leafId = rec.paneKey.slice(rec.tabId.length + 1);
          if (cur.terminalLayoutsByTabId?.[rec.tabId]?.ptyIdsByLeafId?.[leafId]) {
            bound += 1;
          }
        }
        return bound;
      };

      const t0 = performance.now();
      let succeeded = 0;

      if (useMainLayout) {
        const replies = await Promise.all(
          wave.map((rec) =>
            window.api.runtime.call({
              method: 'layout.apply',
              params: {
                command: {
                  type: 'wake',
                  workspace: rec.worktreeId,
                  tabId: rec.tabId,
                  paneKeys: [rec.paneKey]
                }
              }
            }).catch((e) => ({ ok: false, error: String(e) }))
          )
        );
        for (const r of replies) {
          if (r?.ok && r?.result?.ok !== false) succeeded += 1;
        }
      } else {
        const results = await Promise.all(
          wave.map(async (rec) => {
            const wt = localWtById.get(rec.worktreeId);
            const leafId = rec.paneKey.slice(rec.tabId.length + 1);
            const override = cmdOverrides[rec.agent];
            const resumeId = String(rec.providerSession?.id ?? '').replace(/[^a-zA-Z0-9_-]/g, '');
            const command = rec.agent === 'codex'
              ? override + ' resume ' + resumeId
              : override + ' --resume ' + resumeId;
            const spawned = await window.api.pty.spawn({
              cols: 120,
              rows: 36,
              cwd: wt?.path,
              worktreeId: rec.worktreeId,
              tabId: rec.tabId,
              leafId,
              command,
              launchAgent: rec.agent,
              resumeProviderSession: rec.providerSession,
              resumeOrigin: 'saved',
              spawnIntent: 'user-resume',
              initiallyHidden: true
            }).catch(() => null);
            if (spawned?.id) {
              store.getState().replaceTerminalLayoutPanePtyId?.(rec.tabId, leafId, spawned.id);
              store.getState().clearSleepingAgentSession?.(rec.paneKey);
              return spawned.id;
            }
            return null;
          })
        );
        for (const id of results) {
          if (id) succeeded += 1;
        }
      }

      // Shared stop condition: wait until all resumed panes are bound in terminalLayoutsByTabId.
      let launchedPtys = countBound();
      const bindDeadline = Date.now() + 25_000;
      while (launchedPtys < wave.length && Date.now() < bindDeadline) {
        await new Promise((r) => setTimeout(r, 50));
        launchedPtys = countBound();
      }
      const bindMs = Math.round(performance.now() - t0);

      for (const rec of wave.slice(0, 5)) {
        store.getState().setActiveWorktree(rec.worktreeId);
        await new Promise((r) => requestAnimationFrame(r));
      }
      await waitPaint();
      // Symmetrical post-wave settle (exceeds the 150ms switch-off session-write debounce).
      await new Promise((r) => setTimeout(r, 300));
      return {
        mode,
        spawnIntent: 'user-resume',
        stubbed: true,
        waveSize: wave.length,
        succeeded,
        launchedPtys,
        bindMs,
        waveMs: Math.round(performance.now() - t0)
      };
    })()`,
    { timeoutMs: 60_000 }
  )
}
