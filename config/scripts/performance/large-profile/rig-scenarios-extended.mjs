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
 * 3 rounds of splitting to 4 panes, reordering panes (movePane + equalize), and closing back to 1 pane.
 * Uses explicit layoutOwner selection (never error-text matching):
 * - layoutOwner='main': layout.apply RPCs (splitPane, movePane, equalizePanes, closePane).
 * - layoutOwner='window': like-for-like switch-off path (real PTY spawn/kill + setTabLayout + debounce flush).
 */
export async function runScenarioPaneSplitCloseReorder(app, { layoutOwner = 'main' } = {}) {
  await waitForLocalWorktrees(app)
  const useMainLayout = layoutOwner === 'main'
  return app.rendererClient.evalJson(
    `(async () => {
      const store = window.__store;
      const useMainLayout = ${JSON.stringify(useMainLayout)};
      const mode = useMainLayout ? 'layout-apply' : 'store-switch-off';
      const s0 = store.getState();
      const localWts = Object.values(s0.worktreesByRepo ?? {})
        .flat()
        .filter((w) => w && (!w.hostId || w.hostId === 'local') && (s0.tabsByWorktree?.[w.id]?.length ?? 0) > 0);
      const wt = localWts[0] ?? null;
      const wtId = wt?.id || s0.activeWorktreeId || Object.keys(s0.tabsByWorktree ?? {})[0];
      const wtPath = wt?.path;
      if (!wtId) return { skipped: true, mode, reason: 'no local worktree' };
      store.getState().setActiveWorktree(wtId);
      const waitPaint = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      await waitPaint();
      await new Promise((r) => setTimeout(r, 150));

      const st0 = store.getState();
      const tabsNow = st0.tabsByWorktree?.[wtId] ?? [];
      const tab = tabsNow.find((t) => st0.terminalLayoutsByTabId?.[t.id]?.activeLeafId) ?? tabsNow[0];
      const baseLeafId = tab ? st0.terminalLayoutsByTabId?.[tab.id]?.activeLeafId : null;
      if (!tab || !baseLeafId) return { skipped: true, mode, reason: 'no terminal tab/leaf' };

      const timings = { splitMs: [], reorderMs: [], closeMs: [] };
      const rpcTimings = { splitMs: [], movePaneMs: [], equalizeMs: [], reorderMs: [], closeMs: [] };
      const okCounts = { split: 0, reorder: 0, close: 0 };

      if (useMainLayout) {
        const applyLayout = (command) =>
          window.api.runtime.call({
            method: 'layout.apply',
            params: { command: { ...command, workspace: wtId, tabId: tab.id } }
          }).catch((e) => ({ ok: false, error: String(e) }));

        for (let round = 0; round < 3; round += 1) {
          const curLeaf = store.getState().terminalLayoutsByTabId?.[tab.id]?.activeLeafId ?? baseLeafId;
          const createdLeaves = [];

          let t0 = performance.now();
          const s1 = await applyLayout({ type: 'splitPane', leafId: curLeaf, direction: 'vertical' });
          rpcTimings.splitMs.push(Math.round((performance.now() - t0) * 10) / 10);
          const leafB = s1?.result?.result?.leafId;
          if (leafB) {
            createdLeaves.push(leafB);
            okCounts.split += 1;
          }
          await waitPaint();
          timings.splitMs.push(Math.round((performance.now() - t0) * 10) / 10);

          t0 = performance.now();
          const s2 = await applyLayout({ type: 'splitPane', leafId: leafB ?? curLeaf, direction: 'horizontal' });
          rpcTimings.splitMs.push(Math.round((performance.now() - t0) * 10) / 10);
          const leafC = s2?.result?.result?.leafId;
          if (leafC) {
            createdLeaves.push(leafC);
            okCounts.split += 1;
          }
          await waitPaint();
          timings.splitMs.push(Math.round((performance.now() - t0) * 10) / 10);

          t0 = performance.now();
          const s3 = await applyLayout({ type: 'splitPane', leafId: curLeaf, direction: 'horizontal' });
          rpcTimings.splitMs.push(Math.round((performance.now() - t0) * 10) / 10);
          const leafD = s3?.result?.result?.leafId;
          if (leafD) {
            createdLeaves.push(leafD);
            okCounts.split += 1;
          }
          await waitPaint();
          timings.splitMs.push(Math.round((performance.now() - t0) * 10) / 10);

          if (leafD && leafC && leafB) {
            t0 = performance.now();
            const m1 = await applyLayout({ type: 'movePane', leafId: leafD, targetLeafId: curLeaf, side: 'left' });
            const m1Rpc = Math.round((performance.now() - t0) * 10) / 10;
            rpcTimings.movePaneMs.push(m1Rpc);
            rpcTimings.reorderMs.push(m1Rpc);
            if (m1?.ok && m1?.result?.ok !== false) okCounts.reorder += 1;
            await waitPaint();
            timings.reorderMs.push(Math.round((performance.now() - t0) * 10) / 10);

            t0 = performance.now();
            const m2 = await applyLayout({ type: 'movePane', leafId: leafC, targetLeafId: leafB, side: 'top' });
            const m2Rpc = Math.round((performance.now() - t0) * 10) / 10;
            rpcTimings.movePaneMs.push(m2Rpc);
            rpcTimings.reorderMs.push(m2Rpc);
            if (m2?.ok && m2?.result?.ok !== false) okCounts.reorder += 1;
            await waitPaint();
            timings.reorderMs.push(Math.round((performance.now() - t0) * 10) / 10);

            t0 = performance.now();
            const eq = await applyLayout({ type: 'equalizePanes' });
            const eqRpc = Math.round((performance.now() - t0) * 10) / 10;
            rpcTimings.equalizeMs.push(eqRpc);
            rpcTimings.reorderMs.push(eqRpc);
            if (eq?.ok && eq?.result?.ok !== false) okCounts.reorder += 1;
            await waitPaint();
            timings.reorderMs.push(Math.round((performance.now() - t0) * 10) / 10);
          }

          for (const lid of [...createdLeaves].reverse()) {
            t0 = performance.now();
            const cl = await applyLayout({ type: 'closePane', leafId: lid });
            rpcTimings.closeMs.push(Math.round((performance.now() - t0) * 10) / 10);
            if (cl?.ok && cl?.result?.ok !== false) okCounts.close += 1;
            await waitPaint();
            timings.closeMs.push(Math.round((performance.now() - t0) * 10) / 10);
          }
          await new Promise((r) => setTimeout(r, 150));
        }
      } else {
        // Switch-off path: spawn real PTYs on split, kill on close, and wait past the 150ms debounce so session saves land in main.
        const origLayout = structuredClone(store.getState().terminalLayoutsByTabId?.[tab.id]);
        const waitDebounce = () => new Promise((r) => setTimeout(r, 220));
        for (let round = 0; round < 3; round += 1) {
          const leafB = 'rig-pane-b-' + round;
          const leafC = 'rig-pane-c-' + round;
          const leafD = 'rig-pane-d-' + round;
          const baseTitles = origLayout?.titlesByLeafId ?? { [baseLeafId]: 'zsh' };
          const ptyByLeaf = { ...(origLayout?.ptyIdsByLeafId ?? {}) };

          const spawnLeaf = async (leafId) => {
            const res = await window.api.pty.spawn({
              cols: 120,
              rows: 36,
              cwd: wtPath,
              worktreeId: wtId,
              tabId: tab.id,
              leafId,
              initiallyHidden: true
            }).catch(() => null);
            if (res?.id) ptyByLeaf[leafId] = res.id;
            return res?.id ?? null;
          };

          const killLeaf = async (leafId) => {
            const ptyId = ptyByLeaf[leafId];
            delete ptyByLeaf[leafId];
            if (ptyId) {
              await window.api.pty.kill(ptyId).catch(() => {});
            }
          };

          const applyStoreLayout = async (root, activeLeafId, extraLeaves) => {
            const titles = { ...baseTitles };
            for (const l of extraLeaves) titles[l] = 'zsh';
            store.getState().setTabLayout(tab.id, {
              ...origLayout,
              root,
              activeLeafId,
              titlesByLeafId: titles,
              ptyIdsByLeafId: { ...ptyByLeaf }
            });
            await waitPaint();
          };

          let t0 = performance.now();
          const ptyB = await spawnLeaf(leafB);
          await applyStoreLayout(
            { type: 'split', direction: 'vertical', ratio: 0.5, first: { type: 'leaf', leafId: baseLeafId }, second: { type: 'leaf', leafId: leafB } },
            leafB,
            [leafB]
          );
          if (ptyB) okCounts.split += 1;
          timings.splitMs.push(Math.round((performance.now() - t0) * 10) / 10);

          t0 = performance.now();
          const ptyC = await spawnLeaf(leafC);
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
          if (ptyC) okCounts.split += 1;
          timings.splitMs.push(Math.round((performance.now() - t0) * 10) / 10);

          t0 = performance.now();
          const ptyD = await spawnLeaf(leafD);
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
          if (ptyD) okCounts.split += 1;
          timings.splitMs.push(Math.round((performance.now() - t0) * 10) / 10);
          await waitDebounce();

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
          await waitDebounce();

          t0 = performance.now();
          await killLeaf(leafD);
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
          await killLeaf(leafC);
          await applyStoreLayout(
            { type: 'split', direction: 'vertical', ratio: 0.5, first: { type: 'leaf', leafId: baseLeafId }, second: { type: 'leaf', leafId: leafB } },
            baseLeafId,
            [leafB]
          );
          okCounts.close += 1;
          timings.closeMs.push(Math.round((performance.now() - t0) * 10) / 10);

          t0 = performance.now();
          await killLeaf(leafB);
          store.getState().setTabLayout(tab.id, origLayout);
          await waitPaint();
          okCounts.close += 1;
          timings.closeMs.push(Math.round((performance.now() - t0) * 10) / 10);
          await waitDebounce();
        }
      }
      return { mode, worktreeId: wtId, tabId: tab.id, okCounts, timings, rpcTimings };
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
