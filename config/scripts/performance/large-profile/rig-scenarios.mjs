// Interactive workload scenarios for the large-profile perf rig.
import { CdpClient, fetchJsonTargets, waitForTarget } from './cdp-client.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function waitForLocalWorktrees(app, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const count = await app.rendererClient
      .evalJson(
        `(() => {
          const s = window.__store?.getState?.();
          if (!s) return 0;
          if (s.workspaceSessionReady === false || s.hydrationSucceeded === false) return 0;
          const localWts = Object.values(s.worktreesByRepo ?? {})
            .flat()
            .filter((w) => w && (!w.hostId || w.hostId === 'local'));
          const withTabs = localWts.filter((w) => (s.tabsByWorktree?.[w.id]?.length ?? 0) > 0);
          return withTabs.length > 0 ? localWts.length : 0;
        })()`
      )
      .catch(() => 0)
    if (count > 0) {
      return count
    }
    await sleep(250)
  }
  return 0
}

export async function runScenarioWorkspaceSwitch(app) {
  await waitForLocalWorktrees(app)
  return app.rendererClient.evalJson(
    `(async () => {
      const store = window.__store;
      const state = store.getState();
      const allWts = Object.values(state.worktreesByRepo ?? {}).flat().filter((w) => w && w.id);
      const localWts = allWts.filter((w) => !w.hostId || w.hostId === 'local').slice(0, 10);
      const remoteWts = allWts.filter((w) => w.hostId && w.hostId !== 'local').slice(0, 2);
      const targets = [...localWts, ...remoteWts];
      if (targets.length < 2) return { skipped: true, count: targets.length };
      const latenciesMs = [];
      for (const wt of targets) {
        const t0 = performance.now();
        store.getState().setActiveWorktree(wt.id);
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        latenciesMs.push(Math.round((performance.now() - t0) * 10) / 10);
        await new Promise((r) => setTimeout(r, 120));
      }
      latenciesMs.sort((a, b) => a - b);
      return {
        switches: targets.length,
        p50Ms: latenciesMs[Math.floor(latenciesMs.length * 0.5)] ?? 0,
        p95Ms: latenciesMs[Math.min(latenciesMs.length - 1, Math.floor(latenciesMs.length * 0.95))] ?? 0,
        maxMs: latenciesMs[latenciesMs.length - 1] ?? 0,
        latenciesMs
      };
    })()`,
    { timeoutMs: 45_000 }
  )
}

export async function runScenarioTabLifecycle(app, { layoutOwner = 'main' } = {}) {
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
      if (!wtId) return { skipped: true, mode, reason: 'no active worktree' };
      store.getState().setActiveWorktree(wtId);
      const waitPaint = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const hasTab = (tabId) =>
        Boolean(store.getState().tabsByWorktree?.[wtId]?.some((t) => t.id === tabId));
      const waitForTabPresence = (tabId, present, timeoutMs = 5_000) => {
        if (!tabId || hasTab(tabId) === present) return Promise.resolve(true);
        return new Promise((resolve) => {
          let done = false;
          let unsub = null;
          let timer = null;
          const finish = (ok) => {
            if (done) return;
            done = true;
            unsub?.();
            clearTimeout(timer);
            resolve(ok);
          };
          unsub = store.subscribe(() => {
            if (hasTab(tabId) === present) finish(true);
          });
          timer = setTimeout(() => finish(hasTab(tabId) === present), timeoutMs);
        });
      };
      const getTabRoot = (tabId) =>
        document.querySelector('.terminal-pane-root[data-terminal-tab-id="' + CSS.escape(tabId) + '"]');
      const waitForTabMounted = async (tabId, timeoutMs = 5_000) => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          const root = getTabRoot(tabId);
          if (root?.querySelector('.pane[data-leaf-id]')) {
            return true;
          }
          await new Promise((r) => setTimeout(r, 25));
        }
        return Boolean(getTabRoot(tabId)?.querySelector('.pane[data-leaf-id]'));
      };
      const waitForLeafPresence = (tabId, leafId, present, timeoutMs = 5_000) => {
        const selector = '.pane[data-leaf-id="' + CSS.escape(leafId) + '"]';
        const check = () => Boolean(getTabRoot(tabId)?.querySelector(selector)) === present;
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
          const root = getTabRoot(tabId) ?? document.body;
          obs.observe(root, { childList: true, subtree: true });
          const timer = setTimeout(() => finish(check()), timeoutMs);
        });
      };
      await waitPaint();
      await new Promise((r) => setTimeout(r, 150));

      const timings = { openMs: [], splitMs: [], reorderMs: [], closeMs: [] };
      const splitResults = [];

      for (let round = 0; round < 3; round += 1) {
        let t0 = performance.now();
        const created = store.getState().createTab(wtId);
        const createdId = typeof created === 'string' ? created : created?.id;
        // Wait for async main-first createTab to commit to the store before waitPaint() so openMs measures real action-to-drawn.
        if (createdId) {
          await waitForTabPresence(createdId, true);
        }
        await waitPaint();
        timings.openMs.push(Math.round((performance.now() - t0) * 10) / 10);
        await new Promise((r) => setTimeout(r, useMainLayout ? 150 : 250));

        const st = store.getState();
        const tabsNow = st.tabsByWorktree?.[wtId] ?? [];
        const activeTabId = st.activeTabIdByWorktree?.[wtId];
        const splitTab =
          tabsNow.find((t) => t.id === activeTabId && st.terminalLayoutsByTabId?.[t.id]?.activeLeafId) ??
          tabsNow.find((t) => st.terminalLayoutsByTabId?.[t.id]?.activeLeafId) ??
          tabsNow[0];
        const splitLeafId = splitTab ? st.terminalLayoutsByTabId?.[splitTab.id]?.activeLeafId : null;
        if (splitTab && splitLeafId) {
          await waitForTabMounted(splitTab.id);
          t0 = performance.now();
          if (useMainLayout) {
            const splitRes = await window.api.runtime.call({
              method: 'layout.apply',
              params: {
                command: {
                  type: 'splitPane',
                  workspace: wtId,
                  tabId: splitTab.id,
                  leafId: splitLeafId,
                  direction: 'vertical'
                }
              }
            }).catch((e) => ({ ok: false, error: String(e) }));
            const newLeafId = splitRes?.result?.result?.leafId;
            const mounted = newLeafId ? await waitForLeafPresence(splitTab.id, newLeafId, true) : false;
            await waitPaint();
            timings.splitMs.push(Math.round((performance.now() - t0) * 10) / 10);
            splitResults.push(Boolean(splitRes?.ok && splitRes?.result?.ok !== false && mounted));
            if (newLeafId) {
              const unmountPromise = waitForLeafPresence(splitTab.id, newLeafId, false);
              await window.api.runtime.call({
                method: 'layout.apply',
                params: {
                  command: {
                    type: 'closePane',
                    workspace: wtId,
                    tabId: splitTab.id,
                    leafId: newLeafId
                  }
                }
              }).catch(() => {});
              await unmountPromise;
              await waitPaint();
            }
          } else {
            // Route switch-off splits through PaneManager so both paths mount and close a real split pane.
            const splitLeaf = crypto.randomUUID();
            const mountPromise = waitForLeafPresence(splitTab.id, splitLeaf, true);
            window.dispatchEvent(new CustomEvent('orca-split-terminal-pane', {
              detail: {
                tabId: splitTab.id,
                worktreeId: wtId,
                sourceLeafId: splitLeafId,
                direction: 'vertical',
                newLeafId: splitLeaf
              }
            }));
            const mounted = await mountPromise;
            await waitPaint();
            timings.splitMs.push(Math.round((performance.now() - t0) * 10) / 10);
            splitResults.push(Boolean(mounted));
            // Wait past the 150ms session-write debounce so switch-off persistence lands inside the window.
            await new Promise((r) => setTimeout(r, 220));
            if (mounted) {
              const unmountPromise = waitForLeafPresence(splitTab.id, splitLeaf, false);
              window.dispatchEvent(new CustomEvent('orca-close-terminal-pane', {
                detail: {
                  tabId: splitTab.id,
                  leafId: splitLeaf,
                  lastPaneCloseReason: 'user'
                }
              }));
              await unmountPromise;
              await waitPaint();
            }
          }
          await new Promise((r) => setTimeout(r, useMainLayout ? 150 : 250));
        }

        const currentTabs = (store.getState().tabsByWorktree?.[wtId] ?? []).map((t) => t.id);
        if (currentTabs.length >= 2) {
          const reversed = [...currentTabs].reverse();
          t0 = performance.now();
          store.getState().reorderTabs(wtId, reversed);
          await waitPaint();
          timings.reorderMs.push(Math.round((performance.now() - t0) * 10) / 10);
          await new Promise((r) => setTimeout(r, useMainLayout ? 120 : 250));
        }

        const closeTarget = createdId || currentTabs[currentTabs.length - 1];
        if (closeTarget) {
          t0 = performance.now();
          store.getState().closeTab(closeTarget);
          await waitPaint();
          timings.closeMs.push(Math.round((performance.now() - t0) * 10) / 10);
          await new Promise((r) => setTimeout(r, useMainLayout ? 150 : 250));
        }
      }
      return { mode, worktreeId: wtId, timings, splitResults };
    })()`,
    { timeoutMs: 45_000 }
  )
}

export async function runScenarioSidebarInteract(app) {
  await waitForLocalWorktrees(app)
  return app.rendererClient.evalJson(
    `(async () => {
      const store = window.__store;
      const waitPaint = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const out = { scrollSteps: 0, scrollMaxTop: 0, filterChanges: [], searchTimingsMs: [] };

      const candidates = [
        document.querySelector('[data-sidebar-projects-list]'),
        document.querySelector('[data-sidebar-content-viewport]'),
        ...document.querySelectorAll('[data-sidebar-content-viewport] *'),
        ...document.querySelectorAll('aside *')
      ].filter(Boolean);
      const scroller = candidates.find((el) => el.scrollHeight > el.clientHeight + 100);
      if (scroller) {
        const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        out.scrollMaxTop = maxTop;
        for (let step = 1; step <= 20; step += 1) {
          scroller.scrollTop = Math.round((maxTop * step) / 20);
          scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
          await waitPaint();
          out.scrollSteps += 1;
        }
        scroller.scrollTop = 0;
        await waitPaint();
      }

      const origGroupBy = store.getState().groupBy;
      const origHostScope = store.getState().workspaceHostScope;
      for (const nextGroup of ['none', 'workspace-status', 'repo']) {
        const t0 = performance.now();
        store.getState().setGroupBy?.(nextGroup);
        await waitPaint();
        out.filterChanges.push({ groupBy: nextGroup, ms: Math.round((performance.now() - t0) * 10) / 10 });
        await new Promise((r) => setTimeout(r, 100));
      }
      store.getState().setGroupBy?.(origGroupBy);
      await waitPaint();

      for (const scope of ['local', 'all']) {
        const t0 = performance.now();
        store.getState().setWorkspaceHostScope?.(scope);
        await waitPaint();
        out.filterChanges.push({ hostScope: scope, ms: Math.round((performance.now() - t0) * 10) / 10 });
        await new Promise((r) => setTimeout(r, 100));
      }
      if (origHostScope) store.getState().setWorkspaceHostScope?.(origHostScope);

      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', metaKey: true, bubbles: true }));
      await waitPaint();
      await new Promise((r) => setTimeout(r, 120));
      const searchInput =
        document.querySelector('[role="dialog"] input') ||
        document.querySelector('input[placeholder*="Search" i]') ||
        document.querySelector('input[placeholder*="Jump" i]') ||
        document.querySelector('input[placeholder*="Filter" i]');
      if (searchInput) {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
        for (const q of ['feat-00', 'feat-0042', 'remote-feat', '']) {
          const t0 = performance.now();
          setter?.call(searchInput, q);
          searchInput.dispatchEvent(new Event('input', { bubbles: true }));
          await waitPaint();
          await new Promise((r) => setTimeout(r, 100));
          out.searchTimingsMs.push({ query: q, ms: Math.round((performance.now() - t0) * 10) / 10 });
        }
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await waitPaint();
      } else {
        out.searchNote = 'no visible search input found';
      }
      return out;
    })()`,
    { timeoutMs: 45_000 }
  )
}

export async function runScenarioWorktreeRefresh(app) {
  return app.rendererClient.evalJson(
    `(async () => {
      const store = window.__store;
      const t0 = performance.now();
      const results = await store.getState().fetchAllWorktrees({ requireAuthoritative: true });
      const elapsedMs = Math.round(performance.now() - t0);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return {
        elapsedMs,
        reposRefreshed: Array.isArray(results) ? results.length : 0,
        totalWorktrees: Object.values(store.getState().worktreesByRepo ?? {}).reduce(
          (sum, list) => sum + (Array.isArray(list) ? list.length : 0),
          0
        )
      };
    })()`,
    { timeoutMs: 90_000 }
  )
}

export async function runScenarioPaneSleepWake(app, { layoutOwner = 'main' } = {}) {
  await waitForLocalWorktrees(app)
  const useMainLayout = layoutOwner === 'main'
  return app.rendererClient.evalJson(
    `(async () => {
      const store = window.__store;
      const useMainLayout = ${JSON.stringify(useMainLayout)};
      const mode = useMainLayout ? 'layout-apply' : 'store-switch-off';
      const s = store.getState();
      const localWts = Object.values(s.worktreesByRepo ?? {})
        .flat()
        .filter((w) => w && (!w.hostId || w.hostId === 'local') && (s.tabsByWorktree?.[w.id]?.length ?? 0) > 0);
      const wtId = localWts[0]?.id || s.activeWorktreeId || Object.keys(s.tabsByWorktree ?? {})[0];
      const tabs = s.tabsByWorktree?.[wtId] ?? [];
      const tab = tabs.find((t) => s.terminalLayoutsByTabId?.[t.id]?.activeLeafId) ?? tabs[0];
      if (!wtId || !tab) return { skipped: true, mode, reason: 'no tab for sleep/wake' };
      const layout = s.terminalLayoutsByTabId?.[tab.id];
      const leafId = layout?.activeLeafId;
      if (!leafId) return { skipped: true, mode, reason: 'no leaf for sleep/wake' };
      const paneKey = tab.id + ':' + leafId;
      const timings = { sleepMs: [], wakeMs: [], sleepOk: [], wakeOk: [] };
      const waitPaint = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      for (let round = 0; round < 3; round += 1) {
        const now = Date.now();
        const sleepRecord = {
          paneKey,
          tabId: tab.id,
          worktreeId: wtId,
          agent: 'claude',
          providerSession: { key: 'session_id', id: 'rig-sleep-' + round },
          prompt: 'perf rig sleep',
          state: 'done',
          capturedAt: now,
          updatedAt: now
        };
        let t0 = performance.now();
        if (useMainLayout) {
          const sleepReply = await window.api.runtime.call({
            method: 'layout.apply',
            params: {
              command: {
                type: 'sleep',
                workspace: wtId,
                tabId: tab.id,
                paneKeys: [paneKey],
                records: [sleepRecord],
                recordOnly: true
              }
            }
          }).catch((e) => ({ ok: false, error: String(e) }));
          await waitPaint();
          timings.sleepMs.push(Math.round((performance.now() - t0) * 10) / 10);
          timings.sleepOk.push(Boolean(sleepReply?.ok && sleepReply?.result?.ok !== false));
          await new Promise((r) => setTimeout(r, 150));

          t0 = performance.now();
          const wakeReply = await window.api.runtime.call({
            method: 'layout.apply',
            params: {
              command: {
                type: 'wake',
                workspace: wtId,
                tabId: tab.id,
                paneKeys: [paneKey],
                recordOnly: true
              }
            }
          }).catch((e) => ({ ok: false, error: String(e) }));
          await waitPaint();
          timings.wakeMs.push(Math.round((performance.now() - t0) * 10) / 10);
          timings.wakeOk.push(Boolean(wakeReply?.ok && wakeReply?.result?.ok !== false));
          await new Promise((r) => setTimeout(r, 150));
        } else {
          const prevRec = store.getState().sleepingAgentSessionsByPaneKey?.[paneKey];
          store.getState().rememberSleepingAgentSession?.(sleepRecord, prevRec);
          await waitPaint();
          timings.sleepMs.push(Math.round((performance.now() - t0) * 10) / 10);
          timings.sleepOk.push(Boolean(store.getState().sleepingAgentSessionsByPaneKey?.[paneKey]));
          // Wait past the 150ms session-write debounce so session:patch-entries lands in main.
          await new Promise((r) => setTimeout(r, 250));

          t0 = performance.now();
          store.getState().clearSleepingAgentSession?.(paneKey);
          await waitPaint();
          timings.wakeMs.push(Math.round((performance.now() - t0) * 10) / 10);
          timings.wakeOk.push(!store.getState().sleepingAgentSessionsByPaneKey?.[paneKey]);
          await new Promise((r) => setTimeout(r, 250));
        }
      }
      return { mode, worktreeId: wtId, paneKey, timings };
    })()`,
    { timeoutMs: 45_000 }
  )
}

export async function runScenarioPopoutRoundtrip(app, { layoutOwner = 'main' } = {}) {
  if (layoutOwner !== 'main') {
    return {
      mode: 'skipped-switch-off',
      skipped: true,
      reason: 'window.claim unsupported on switch-off'
    }
  }
  await waitForLocalWorktrees(app)
  const beforeTargets = await fetchJsonTargets(app.cdpPort)
  const beforeIds = new Set(beforeTargets.map((t) => t.id))

  const pick = await app.rendererClient.evalJson(`(() => {
    const s = window.__store.getState();
    const localWts = Object.values(s.worktreesByRepo ?? {})
      .flat()
      .filter((w) => w && (!w.hostId || w.hostId === 'local') && w.id !== s.activeWorktreeId);
    return localWts[5]?.id ?? localWts[0]?.id ?? null;
  })()`)
  if (!pick) {
    return { mode: 'window-claim', skipped: true, reason: 'no local worktree to pop out' }
  }

  const t0 = Date.now()
  const claim = await app.rendererClient.evalJson(
    `(async () => window.api.runtime.call({
      method: 'window.claim',
      params: {
        item: { kind: 'workspace', hostId: 'local', workspaceKey: ${JSON.stringify(pick)} },
        target: 'new-window'
      }
    }).catch((e) => ({ ok: false, error: String(e) })))()`,
    { timeoutMs: 30_000 }
  )
  const claimRpcMs = Date.now() - t0
  const windowKey = claim?.result?.windowKey ?? null
  if (!windowKey) {
    return { mode: 'window-claim', ok: false, claimRpcMs, claim }
  }

  let popoutReadyMs = null
  let popoutHeapMb = null
  try {
    const popTarget = await waitForTarget(
      app.cdpPort,
      (t) => t.type === 'page' && !beforeIds.has(t.id) && !String(t.url).startsWith('devtools://'),
      { timeoutMs: 25_000 }
    )
    const popClient = await CdpClient.connect(popTarget.webSocketDebuggerUrl)
    try {
      const deadline = Date.now() + 20_000
      while (Date.now() < deadline) {
        const painted = await popClient
          .evalJson(`Boolean(document.querySelector('#root')?.childElementCount)`)
          .catch(() => false)
        if (painted) {
          popoutReadyMs = Date.now() - t0
          break
        }
        await sleep(100)
      }
      const heap = await popClient.send('Runtime.getHeapUsage').catch(() => null)
      popoutHeapMb = heap ? Math.round((heap.usedSize ?? 0) / 1048576) : null
    } finally {
      popClient.close()
    }
  } catch {
    popoutReadyMs = -1
  }

  await sleep(500)
  const tRel = Date.now()
  const release = await app.rendererClient.evalJson(
    `(async () => window.api.runtime.call({
      method: 'window.release',
      params: { windowKey: ${JSON.stringify(windowKey)} }
    }))()`,
    { timeoutMs: 25_000 }
  )
  const releaseRpcMs = Date.now() - tRel
  await sleep(500)
  app.snapshotTreeIdentities()

  return {
    mode: 'window-claim',
    worktreeId: pick,
    windowKey,
    claimRpcMs,
    popoutReadyMs,
    popoutHeapMb,
    releaseRpcMs,
    releaseOk: Boolean(release?.ok)
  }
}

export async function runScenarioRemoteReconnect(app) {
  const mainBroadcast = await app.mainClient.evalJson(
    `(async () => {
      try {
        const electron = process.mainModule?.require?.('electron') ?? require('electron');
        const wcs = electron.webContents.getAllWebContents();
        const sendAll = (ch, payload) => {
          for (const wc of wcs) {
            if (!wc.isDestroyed()) wc.send(ch, payload);
          }
        };
        const targetId = 'remote-host-1';
        const statuses = ['disconnected', 'connecting', 'connected'];
        const t0 = performance.now();
        for (const status of statuses) {
          sendAll('ssh:state-changed', {
            targetId,
            state: { targetId, status, error: null, reconnectAttempt: 0, providerEpoch: null }
          });
          await new Promise((r) => setTimeout(r, 250));
        }
        return { ok: true, windowsNotified: wcs.length, broadcastMs: Math.round(performance.now() - t0) };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    })()`,
    { timeoutMs: 20_000 }
  )

  const rendererRecon = await app.rendererClient.evalJson(
    `(async () => {
      const store = window.__store;
      const t0 = performance.now();
      await store.getState().fetchRepos?.({ runtimeEnvironmentId: null }).catch(() => {});
      const remoteRepos = (store.getState().repos ?? []).filter(
        (r) => r.connectionId === 'remote-host-1' || r.executionHostId === 'ssh:remote-host-1'
      );
      const states = store.getState().sshConnectionStates;
      const observedStatus = (typeof states?.get === 'function' ? states.get('remote-host-1') : states?.['remote-host-1'])?.status ?? null;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return {
        remoteReposOnTarget: remoteRepos.length,
        observedStatus,
        reconcileMs: Math.round(performance.now() - t0)
      };
    })()`,
    { timeoutMs: 20_000 }
  )

  return { mainBroadcast, rendererRecon }
}
