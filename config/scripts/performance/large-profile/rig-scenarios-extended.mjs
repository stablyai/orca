// Extended scale-audit scenarios for the large-profile perf rig.
// Covers rapid switching, pane split/close/reorder, agent resume waves, all-SSH reconnect,
// system sleep/wake (powerMonitor), paired-client snapshots, bulk worktree delete, and repo removal.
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

/** 3 rounds of splitting to 4 panes, reordering panes (movePane + equalize), and closing back to 1 pane. */
export async function runScenarioPaneSplitCloseReorder(app) {
  await waitForLocalWorktrees(app)
  return app.rendererClient.evalJson(
    `(async () => {
      const store = window.__store;
      const s0 = store.getState();
      const localWts = Object.values(s0.worktreesByRepo ?? {})
        .flat()
        .filter((w) => w && (!w.hostId || w.hostId === 'local') && (s0.tabsByWorktree?.[w.id]?.length ?? 0) > 0);
      const wtId = localWts[0]?.id || s0.activeWorktreeId || Object.keys(s0.tabsByWorktree ?? {})[0];
      if (!wtId) return { skipped: true, reason: 'no local worktree' };
      store.getState().setActiveWorktree(wtId);
      const waitPaint = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      await waitPaint();
      await new Promise((r) => setTimeout(r, 150));

      const st0 = store.getState();
      const tabsNow = st0.tabsByWorktree?.[wtId] ?? [];
      const tab = tabsNow.find((t) => st0.terminalLayoutsByTabId?.[t.id]?.activeLeafId) ?? tabsNow[0];
      const baseLeafId = tab ? st0.terminalLayoutsByTabId?.[tab.id]?.activeLeafId : null;
      if (!tab || !baseLeafId) return { skipped: true, reason: 'no terminal tab/leaf' };

      const applyLayout = (command) =>
        window.api.runtime.call({
          method: 'layout.apply',
          params: { command: { ...command, workspace: wtId, tabId: tab.id } }
        }).catch((e) => ({ ok: false, error: String(e) }));

      const isMethodUnavailable = (res) =>
        !res?.ok && /method_not_found|unknown method|not found/i.test(String(res?.error?.code ?? res?.error?.message ?? res?.error ?? ''));

      const timings = { splitMs: [], reorderMs: [], closeMs: [] };
      const okCounts = { split: 0, reorder: 0, close: 0 };
      let mode = 'layout-apply';

      const probe = await applyLayout({ type: 'splitPane', leafId: baseLeafId, direction: 'vertical' });
      if (isMethodUnavailable(probe)) {
        mode = 'store-setTabLayout';
      } else if (probe?.result?.result?.leafId) {
        await applyLayout({ type: 'closePane', leafId: probe.result.result.leafId });
        await waitPaint();
      }

      if (mode === 'layout-apply') {
        for (let round = 0; round < 3; round += 1) {
          const curLeaf = store.getState().terminalLayoutsByTabId?.[tab.id]?.activeLeafId ?? baseLeafId;
          const createdLeaves = [];

          // 3 splits -> 4 panes
          let t0 = performance.now();
          const s1 = await applyLayout({ type: 'splitPane', leafId: curLeaf, direction: 'vertical' });
          const leafB = s1?.result?.result?.leafId;
          if (leafB) {
            createdLeaves.push(leafB);
            okCounts.split += 1;
          }
          await waitPaint();
          timings.splitMs.push(Math.round((performance.now() - t0) * 10) / 10);

          t0 = performance.now();
          const s2 = await applyLayout({ type: 'splitPane', leafId: leafB ?? curLeaf, direction: 'horizontal' });
          const leafC = s2?.result?.result?.leafId;
          if (leafC) {
            createdLeaves.push(leafC);
            okCounts.split += 1;
          }
          await waitPaint();
          timings.splitMs.push(Math.round((performance.now() - t0) * 10) / 10);

          t0 = performance.now();
          const s3 = await applyLayout({ type: 'splitPane', leafId: curLeaf, direction: 'horizontal' });
          const leafD = s3?.result?.result?.leafId;
          if (leafD) {
            createdLeaves.push(leafD);
            okCounts.split += 1;
          }
          await waitPaint();
          timings.splitMs.push(Math.round((performance.now() - t0) * 10) / 10);

          // 2 reorders + equalize
          if (leafD && leafC && leafB) {
            t0 = performance.now();
            const m1 = await applyLayout({ type: 'movePane', leafId: leafD, targetLeafId: curLeaf, side: 'left' });
            if (m1?.ok && m1?.result?.ok !== false) okCounts.reorder += 1;
            await waitPaint();
            timings.reorderMs.push(Math.round((performance.now() - t0) * 10) / 10);

            t0 = performance.now();
            const m2 = await applyLayout({ type: 'movePane', leafId: leafC, targetLeafId: leafB, side: 'top' });
            if (m2?.ok && m2?.result?.ok !== false) okCounts.reorder += 1;
            await waitPaint();
            timings.reorderMs.push(Math.round((performance.now() - t0) * 10) / 10);

            t0 = performance.now();
            const eq = await applyLayout({ type: 'equalizePanes' });
            if (eq?.ok && eq?.result?.ok !== false) okCounts.reorder += 1;
            await waitPaint();
            timings.reorderMs.push(Math.round((performance.now() - t0) * 10) / 10);
          }

          // Close all 3 created panes
          for (const lid of [...createdLeaves].reverse()) {
            t0 = performance.now();
            const cl = await applyLayout({ type: 'closePane', leafId: lid });
            if (cl?.ok && cl?.result?.ok !== false) okCounts.close += 1;
            await waitPaint();
            timings.closeMs.push(Math.round((performance.now() - t0) * 10) / 10);
          }
          await new Promise((r) => setTimeout(r, 100));
        }
      } else {
        // Switch-off path (origin/main): mutate terminalLayoutsByTabId via store.setTabLayout
        const origLayout = structuredClone(store.getState().terminalLayoutsByTabId?.[tab.id]);
        for (let round = 0; round < 3; round += 1) {
          const leafB = 'rig-pane-b-' + round;
          const leafC = 'rig-pane-c-' + round;
          const leafD = 'rig-pane-d-' + round;
          const baseTitles = origLayout?.titlesByLeafId ?? { [baseLeafId]: 'zsh' };

          const applyStoreLayout = async (root, activeLeafId, extraLeaves) => {
            const titles = { ...baseTitles };
            for (const l of extraLeaves) titles[l] = 'zsh';
            store.getState().setTabLayout(tab.id, {
              ...origLayout,
              root,
              activeLeafId,
              titlesByLeafId: titles
            });
            await waitPaint();
          };

          let t0 = performance.now();
          await applyStoreLayout(
            { type: 'split', direction: 'vertical', ratio: 0.5, first: { type: 'leaf', leafId: baseLeafId }, second: { type: 'leaf', leafId: leafB } },
            leafB,
            [leafB]
          );
          okCounts.split += 1;
          timings.splitMs.push(Math.round((performance.now() - t0) * 10) / 10);

          t0 = performance.now();
          await applyStoreLayout(
            {
              type: 'split',
              direction: 'vertical',
              ratio: 0.5,
              first: { type: 'leaf', leafId: baseLeafId },
              second: { type: 'split', direction: 'horizontal', ratio: 0.5, first: { type: 'leaf', leafId: leafB }, second: { type: 'leaf', leafId: leafC } }
            },
            leafC,
            [leafB, leafC]
          );
          okCounts.split += 1;
          timings.splitMs.push(Math.round((performance.now() - t0) * 10) / 10);

          t0 = performance.now();
          await applyStoreLayout(
            {
              type: 'split',
              direction: 'vertical',
              ratio: 0.5,
              first: { type: 'split', direction: 'horizontal', ratio: 0.5, first: { type: 'leaf', leafId: baseLeafId }, second: { type: 'leaf', leafId: leafD } },
              second: { type: 'split', direction: 'horizontal', ratio: 0.5, first: { type: 'leaf', leafId: leafB }, second: { type: 'leaf', leafId: leafC } }
            },
            leafD,
            [leafB, leafC, leafD]
          );
          okCounts.split += 1;
          timings.splitMs.push(Math.round((performance.now() - t0) * 10) / 10);

          // 2 reorders + equalize
          t0 = performance.now();
          await applyStoreLayout(
            {
              type: 'split',
              direction: 'vertical',
              ratio: 0.45,
              first: { type: 'split', direction: 'vertical', ratio: 0.5, first: { type: 'leaf', leafId: leafD }, second: { type: 'leaf', leafId: baseLeafId } },
              second: { type: 'split', direction: 'horizontal', ratio: 0.5, first: { type: 'leaf', leafId: leafB }, second: { type: 'leaf', leafId: leafC } }
            },
            leafD,
            [leafB, leafC, leafD]
          );
          okCounts.reorder += 1;
          timings.reorderMs.push(Math.round((performance.now() - t0) * 10) / 10);

          t0 = performance.now();
          await applyStoreLayout(
            {
              type: 'split',
              direction: 'vertical',
              ratio: 0.55,
              first: { type: 'split', direction: 'vertical', ratio: 0.5, first: { type: 'leaf', leafId: leafD }, second: { type: 'leaf', leafId: baseLeafId } },
              second: { type: 'split', direction: 'horizontal', ratio: 0.5, first: { type: 'leaf', leafId: leafC }, second: { type: 'leaf', leafId: leafB } }
            },
            leafC,
            [leafB, leafC, leafD]
          );
          okCounts.reorder += 1;
          timings.reorderMs.push(Math.round((performance.now() - t0) * 10) / 10);

          t0 = performance.now();
          await applyStoreLayout(
            {
              type: 'split',
              direction: 'vertical',
              ratio: 0.5,
              first: { type: 'split', direction: 'vertical', ratio: 0.5, first: { type: 'leaf', leafId: leafD }, second: { type: 'leaf', leafId: baseLeafId } },
              second: { type: 'split', direction: 'horizontal', ratio: 0.5, first: { type: 'leaf', leafId: leafC }, second: { type: 'leaf', leafId: leafB } }
            },
            leafC,
            [leafB, leafC, leafD]
          );
          okCounts.reorder += 1;
          timings.reorderMs.push(Math.round((performance.now() - t0) * 10) / 10);

          // 3 closes
          t0 = performance.now();
          await applyStoreLayout(
            {
              type: 'split',
              direction: 'vertical',
              ratio: 0.5,
              first: { type: 'leaf', leafId: baseLeafId },
              second: { type: 'split', direction: 'horizontal', ratio: 0.5, first: { type: 'leaf', leafId: leafC }, second: { type: 'leaf', leafId: leafB } }
            },
            baseLeafId,
            [leafB, leafC]
          );
          okCounts.close += 1;
          timings.closeMs.push(Math.round((performance.now() - t0) * 10) / 10);

          t0 = performance.now();
          await applyStoreLayout(
            { type: 'split', direction: 'vertical', ratio: 0.5, first: { type: 'leaf', leafId: baseLeafId }, second: { type: 'leaf', leafId: leafB } },
            baseLeafId,
            [leafB]
          );
          okCounts.close += 1;
          timings.closeMs.push(Math.round((performance.now() - t0) * 10) / 10);

          t0 = performance.now();
          store.getState().setTabLayout(tab.id, origLayout);
          await waitPaint();
          okCounts.close += 1;
          timings.closeMs.push(Math.round((performance.now() - t0) * 10) / 10);
          await new Promise((r) => setTimeout(r, 100));
        }
      }
      return { mode, worktreeId: wtId, tabId: tab.id, okCounts, timings };
    })()`,
    { timeoutMs: 60_000 }
  )
}

/** Concurrent resume wave of 30 sleeping agent sessions across distinct local worktrees. */
export async function runScenarioAgentResumeWave(app) {
  await waitForLocalWorktrees(app)
  return app.rendererClient.evalJson(
    `(async () => {
      const store = window.__store;
      const s = store.getState();
      const localWtSet = new Set(
        Object.values(s.worktreesByRepo ?? {})
          .flat()
          .filter((w) => w && (!w.hostId || w.hostId === 'local'))
          .map((w) => w.id)
      );
      const sleeping = Object.values(s.sleepingAgentSessionsByPaneKey ?? {}).filter(
        (rec) => rec && rec.paneKey && rec.tabId && rec.worktreeId && localWtSet.has(rec.worktreeId)
      );
      const wave = sleeping.slice(0, 30);
      if (wave.length === 0) return { skipped: true, reason: 'no sleeping local agent sessions' };

      const waitPaint = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const t0 = performance.now();

      // Probe first wake to detect switch-on (layout.apply) vs switch-off (store clear + session patch).
      const first = wave[0];
      const probe = await window.api.runtime.call({
        method: 'layout.apply',
        params: {
          command: {
            type: 'wake',
            workspace: first.worktreeId,
            tabId: first.tabId,
            paneKeys: [first.paneKey],
            recordOnly: true
          }
        }
      }).catch((e) => ({ ok: false, error: String(e) }));

      const switchOff = !probe?.ok && /method_not_found|unknown method|not found/i.test(
        String(probe?.error?.code ?? probe?.error?.message ?? probe?.error ?? '')
      );

      let succeeded = 0;
      let mode = 'layout-apply';
      if (!switchOff) {
        if (probe?.ok && probe?.result?.ok !== false) succeeded += 1;
        const rest = await Promise.all(
          wave.slice(1).map((rec) =>
            window.api.runtime.call({
              method: 'layout.apply',
              params: {
                command: {
                  type: 'wake',
                  workspace: rec.worktreeId,
                  tabId: rec.tabId,
                  paneKeys: [rec.paneKey],
                  recordOnly: true
                }
              }
            }).catch((e) => ({ ok: false, error: String(e) }))
          )
        );
        for (const r of rest) {
          if (r?.ok && r?.result?.ok !== false) succeeded += 1;
        }
      } else {
        mode = 'store-clear-sleeping';
        for (const rec of wave) {
          store.getState().clearSleepingAgentSession?.(rec.paneKey);
          succeeded += 1;
        }
      }

      // Activate first 5 resumed workspaces to trigger pane/status reconciliation like a user wave.
      for (const rec of wave.slice(0, 5)) {
        store.getState().setActiveWorktree(rec.worktreeId);
        await new Promise((r) => requestAnimationFrame(r));
      }
      await waitPaint();
      await new Promise((r) => setTimeout(r, 400));
      return {
        mode,
        waveSize: wave.length,
        succeeded,
        waveMs: Math.round(performance.now() - t0)
      };
    })()`,
    { timeoutMs: 60_000 }
  )
}
