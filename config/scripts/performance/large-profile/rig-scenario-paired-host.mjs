// Steady-state paired-host updates scenario across 3 open windows (1 main + 2 satellite local windows).
import fs from 'node:fs'
import path from 'node:path'
import { CdpClient, fetchJsonTargets } from './cdp-client.mjs'
import { waitForLocalWorktrees } from './rig-scenarios.mjs'

/**
 * Steady-state paired-host updates across 3 open windows (1 main + 2 satellite local-workspace windows)
 * with paired `runtime:*` partitions and legacy spilled entries present.
 * Drives periodic paired-host mirror updates (title, layout, active tab) into all open windows plus
 * interleaved local edits so all three paired-host fallback paths are exercised end-to-end.
 */
export async function runScenarioPairedHostUpdates(
  app,
  { layoutOwner = 'main', userDataDir = null, rounds = 36, intervalMs = 180 } = {}
) {
  await waitForLocalWorktrees(app)
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

  // Connect CDP clients to all open renderer windows (main + satellite pop-outs).
  const openedTempWindows = []
  const listPageTargets = async () =>
    (await fetchJsonTargets(app.cdpPort)).filter(
      (t) => t.type === 'page' && t.webSocketDebuggerUrl && !String(t.url).startsWith('devtools://')
    )

  let pageTargets = await listPageTargets()
  if (layoutOwner === 'main' && pageTargets.length < 3) {
    const needed = 3 - pageTargets.length
    const localPicks = await app.rendererClient.evalJson(`(() => {
      const s = window.__store.getState();
      return Object.values(s.worktreesByRepo ?? {})
        .flat()
        .filter((w) => w && (!w.hostId || w.hostId === 'local') && w.id !== s.activeWorktreeId)
        .slice(10, 10 + ${needed})
        .map((w) => w.id);
    })()`)
    for (const wtId of localPicks ?? []) {
      const claim = await app.rendererClient.evalJson(
        `(async () => window.api.runtime.call({
          method: 'window.claim',
          params: {
            item: { kind: 'workspace', hostId: 'local', workspaceKey: ${JSON.stringify(wtId)} },
            target: 'new-window'
          }
        }).catch(() => null))()`,
        { timeoutMs: 20_000 }
      )
      if (claim?.result?.windowKey) {
        openedTempWindows.push(claim.result.windowKey)
        await sleep(1_200)
      }
    }
    pageTargets = await listPageTargets()
  }

  const extraClients = []
  try {
    const mainTargetUrl = app.rendererTarget?.webSocketDebuggerUrl ?? null
    const seenUrls = new Set(mainTargetUrl ? [mainTargetUrl] : [])
    for (const target of pageTargets) {
      if (seenUrls.has(target.webSocketDebuggerUrl)) {
        continue
      }
      seenUrls.add(target.webSocketDebuggerUrl)
      try {
        const client = await CdpClient.connect(target.webSocketDebuggerUrl)
        extraClients.push(client)
      } catch {}
    }

    // Deduplicate connected clients by windowKey so main is never counted twice.
    const rawClients = [app.rendererClient, ...extraClients]
    const seenWindowKeys = new Set()
    const allClients = []
    for (const client of rawClients) {
      const wKey = await client
        .evalJson(`window.api?.ownership?.windowKey ?? 'main'`, { timeoutMs: 5_000 })
        .catch(() => null)
      if (!wKey || seenWindowKeys.has(wKey)) {
        continue
      }
      seenWindowKeys.add(wKey)
      allClients.push(client)
    }

    // Wait for every open window's store to be ready, then fetch the paired runtime:* partition
    // data once from the main window (which owns runtime:* partitions) and mirror it into all
    // open windows — matching live paired-host mirror hydration across 3 open windows.
    await Promise.all(
      allClients.map((client) =>
        client
          .evalJson(
            `(async () => {
              const deadline = Date.now() + 15000;
              while (Date.now() < deadline) {
                const s = window.__store?.getState?.();
                if (s?.workspaceSessionReady && s?.repos?.length > 0) return true;
                await new Promise((r) => setTimeout(r, 150));
              }
              return false;
            })()`,
            { timeoutMs: 20_000 }
          )
          .catch(() => false)
      )
    )

    const pairedBundle = await app.rendererClient.evalJson(
      `(async () => {
        const s = window.__store?.getState?.();
        if (!s) return { pairedHosts: [], partitions: {}, samples: [], localWts: [] };
        const pairedRepos = (s.repos ?? []).filter(
          (r) => typeof r.executionHostId === 'string' && r.executionHostId.startsWith('runtime:')
        );
        const pairedHosts = [...new Set(pairedRepos.map((r) => r.executionHostId))];
        const partitions = {};
        const samples = [];
        const spilledSamples = [];
        for (const hostId of pairedHosts) {
          const hostRepoIds = new Set(
            pairedRepos.filter((r) => r.executionHostId === hostId).map((r) => r.id)
          );
          const saved = await window.api.session.get(hostId).catch(() => null);
          const tabsByWorktree = {};
          const unifiedTabs = {};
          const tabGroups = {};
          const tabGroupLayouts = {};
          const terminalLayoutsByTabId = {};
          const activeTabIdByWorktree = {};
          const activeGroupIdByWorktree = {};
          for (const [wtId, tabs] of Object.entries(saved?.tabsByWorktree ?? {})) {
            if (!Array.isArray(tabs) || tabs.length === 0) {
              continue;
            }
            if (!hostRepoIds.has(wtId.split('::')[0])) {
              spilledSamples.push({ hostId, wtId, tabs });
              continue;
            }
            tabsByWorktree[wtId] = tabs;
            if (saved.unifiedTabs?.[wtId]) unifiedTabs[wtId] = saved.unifiedTabs[wtId];
            if (saved.tabGroups?.[wtId]) tabGroups[wtId] = saved.tabGroups[wtId];
            if (saved.tabGroupLayouts?.[wtId]) tabGroupLayouts[wtId] = saved.tabGroupLayouts[wtId];
            if (saved.activeTabIdByWorktree?.[wtId]) {
              activeTabIdByWorktree[wtId] = saved.activeTabIdByWorktree[wtId];
            }
            if (saved.activeGroupIdByWorktree?.[wtId]) {
              activeGroupIdByWorktree[wtId] = saved.activeGroupIdByWorktree[wtId];
            }
            for (const tab of tabs) {
              if (saved.terminalLayoutsByTabId?.[tab.id]) {
                terminalLayoutsByTabId[tab.id] = saved.terminalLayoutsByTabId[tab.id];
              }
            }
            if (samples.filter((x) => x.hostId === hostId).length < 6) {
              const tab = tabs[0];
              const leafId = saved.terminalLayoutsByTabId?.[tab?.id]?.activeLeafId ?? null;
              if (tab && leafId) {
                samples.push({
                  hostId,
                  wtId,
                  tabId: tab.id,
                  altTabId: tabs[1]?.id ?? tab.id,
                  leafId
                });
              }
            }
          }
          partitions[hostId] = {
            tabsByWorktree,
            unifiedTabs,
            tabGroups,
            tabGroupLayouts,
            terminalLayoutsByTabId,
            activeTabIdByWorktree,
            activeGroupIdByWorktree
          };
        }
        const localWts = Object.values(s.worktreesByRepo ?? {})
          .flat()
          .filter(
            (w) =>
              w &&
              (!w.hostId || w.hostId === 'local') &&
              (s.tabsByWorktree?.[w.id]?.length ?? 0) > 0
          )
          .slice(0, 3)
          .map((w) => ({ wtId: w.id, tabId: s.tabsByWorktree[w.id][0].id }));
        return { pairedHosts, partitions, samples, spilledSamples, localWts };
      })()`,
      { timeoutMs: 25_000 }
    )

    const hydrateWindow = async (client) =>
      client
        .evalJson(
          `(async () => {
            const s = window.__store?.getState?.();
            if (!s) return { ok: false };
            const bundle = ${JSON.stringify(pairedBundle.partitions)};
            const pairedHosts = ${JSON.stringify(pairedBundle.pairedHosts)};
            const hydrated = new Set(s.hydratedRuntimeSessionHostIds ?? []);
            const nextTabs = { ...s.tabsByWorktree };
            const nextUnified = { ...s.unifiedTabsByWorktree };
            const nextGroups = { ...s.groupsByWorktree };
            const nextLayouts = { ...s.layoutByWorktree };
            const nextTermLayouts = { ...s.terminalLayoutsByTabId };
            const nextActiveTab = { ...s.activeTabIdByWorktree };
            const nextActiveGroup = { ...s.activeGroupIdByWorktree };
            let injectedCount = 0;
            for (const hostId of pairedHosts) {
              const part = bundle[hostId];
              if (!part) continue;
              for (const [wtId, tabs] of Object.entries(part.tabsByWorktree ?? {})) {
                if (!nextTabs[wtId]?.length) {
                  nextTabs[wtId] = tabs;
                  injectedCount += 1;
                }
              }
              Object.assign(nextUnified, part.unifiedTabs ?? {});
              Object.assign(nextGroups, part.tabGroups ?? {});
              Object.assign(nextLayouts, part.tabGroupLayouts ?? {});
              Object.assign(nextTermLayouts, part.terminalLayoutsByTabId ?? {});
              Object.assign(nextActiveTab, part.activeTabIdByWorktree ?? {});
              Object.assign(nextActiveGroup, part.activeGroupIdByWorktree ?? {});
              hydrated.add(hostId);
            }
            if (injectedCount > 0 || pairedHosts.some((h) => !(s.hydratedRuntimeSessionHostIds ?? []).includes(h))) {
              window.__store.setState({
                tabsByWorktree: nextTabs,
                unifiedTabsByWorktree: nextUnified,
                groupsByWorktree: nextGroups,
                layoutByWorktree: nextLayouts,
                terminalLayoutsByTabId: nextTermLayouts,
                activeTabIdByWorktree: nextActiveTab,
                activeGroupIdByWorktree: nextActiveGroup,
                hydratedRuntimeSessionHostIds: [...hydrated]
              });
            }
            return {
              ok: true,
              windowKey: window.api?.ownership?.windowKey ?? 'main',
              windowKind: window.api?.ownership?.windowKind ?? 'main',
              injectedCount
            };
          })()`,
          { timeoutMs: 25_000 }
        )
        .catch((error) => ({ ok: false, error: String(error) }))

    const windowInfos = await Promise.all(allClients.map(hydrateWindow))
    // Let any initial hydration write settle before resetting probes in main/renderer.
    await sleep(800)
    const tracePath = userDataDir ? path.join(userDataDir, 'logs', 'main.trace.ndjson') : null
    const traceStartBytes = tracePath && fs.existsSync(tracePath) ? fs.statSync(tracePath).size : 0
    await app.mainClient.evalJson('globalThis.__largeProfileMainProbe.reset()')
    await app.rendererClient.evalJson('globalThis.__largeProfileRendererProbe.reset()')

    const samples = pairedBundle?.samples ?? []
    const spilledSamples = pairedBundle?.spilledSamples ?? []
    const localWts = pairedBundle?.localWts ?? []
    if (samples.length === 0) {
      return {
        skipped: true,
        reason: 'no paired runtime:* workspaces found in profile',
        openWindowCount: allClients.length,
        pairedHosts: pairedBundle?.pairedHosts ?? [],
        windowInfos
      }
    }

    let pairedTicks = 0
    let spilledRewrites = 0
    let localEdits = 0
    let errors = 0
    for (let r = 0; r < rounds; r += 1) {
      const sample = samples[r % samples.length]
      const kind = r % 3
      const title = r % 2 === 0 ? `Claude Code — Paired tick ${r}` : `Codex — Paired tick ${r}`
      const applyExpr =
        kind === 0
          ? `(() => {
              const s = window.__store?.getState?.();
              if (!s?.tabsByWorktree?.[${JSON.stringify(sample.wtId)}]) return false;
              s.updateTabTitle(${JSON.stringify(sample.tabId)}, ${JSON.stringify(title)});
              return true;
            })()`
          : kind === 1
            ? `(() => {
                const s = window.__store?.getState?.();
                const cur = s?.terminalLayoutsByTabId?.[${JSON.stringify(sample.tabId)}];
                if (!cur) return false;
                window.__store.setState({
                  terminalLayoutsByTabId: {
                    ...s.terminalLayoutsByTabId,
                    [${JSON.stringify(sample.tabId)}]: {
                      ...cur,
                      expandedLeafId: cur.expandedLeafId ? null : ${JSON.stringify(sample.leafId)}
                    }
                  }
                });
                return true;
              })()`
            : `(() => {
                const s = window.__store?.getState?.();
                if (!s?.tabsByWorktree?.[${JSON.stringify(sample.wtId)}]) return false;
                const nextTab = s.activeTabIdByWorktree?.[${JSON.stringify(sample.wtId)}] === ${JSON.stringify(sample.tabId)}
                  ? ${JSON.stringify(sample.altTabId)}
                  : ${JSON.stringify(sample.tabId)};
                window.__store.setState({
                  activeTabIdByWorktree: {
                    ...s.activeTabIdByWorktree,
                    [${JSON.stringify(sample.wtId)}]: nextTab
                  },
                  lastVisitedAtByWorktreeId: {
                    ...s.lastVisitedAtByWorktreeId,
                    [${JSON.stringify(sample.wtId)}]: Date.now()
                  }
                });
                return true;
              })()`

      // Broadcast the paired-host update into every open window simultaneously (matching live mirror fan-out).
      const results = await Promise.all(
        allClients.map((client) =>
          client.evalJson(applyExpr, { timeoutMs: 10_000 }).catch(() => 'err')
        )
      )
      if (results.includes('err')) {
        errors += 1
      }
      pairedTicks += 1

      // Model the paired server rewriting a legacy local-routed ("spilled") entry on every tick (S4).
      if (spilledSamples.length > 0) {
        const spill = spilledSamples[r % spilledSamples.length]
        const nextTabs = spill.tabs.map((tab, idx) =>
          idx === 0
            ? {
                ...tab,
                title: `Spilled Legacy Tab — tick ${r}`
              }
            : tab
        )
        const patchResult = await app.rendererClient
          .evalJson(
            `window.api.session.patchEntries(
              {
                fields: {},
                entries: {
                  tabsByWorktree: {
                    set: { [${JSON.stringify(spill.wtId)}]: ${JSON.stringify(nextTabs)} },
                    remove: []
                  }
                }
              },
              ${JSON.stringify(spill.hostId)}
            )`,
            { timeoutMs: 10_000 }
          )
          .catch(() => null)
        if (patchResult?.status === 'applied') {
          spilledRewrites += 1
        }
      }

      // Interleave a local workspace title edit every 5 rounds on the main window.
      if (r % 5 === 4 && localWts.length > 0) {
        const localPick = localWts[localEdits % localWts.length]
        const localTitle =
          localEdits % 2 === 0
            ? `Claude Code — Local edit ${localEdits}`
            : `Codex — Local edit ${localEdits}`
        await app.rendererClient
          .evalJson(
            `window.__store?.getState?.()?.updateTabTitle(${JSON.stringify(localPick.tabId)}, ${JSON.stringify(localTitle)})`,
            { timeoutMs: 10_000 }
          )
          .catch(() => {
            errors += 1
          })
        localEdits += 1
      }

      await sleep(intervalMs)
    }

    // Allow final debounced session:patch-entries writes to flush into main.
    await sleep(600)
    const sessionWrites = { total: 0, rejectedForeign: 0, byKey: {} }
    if (tracePath && fs.existsSync(tracePath)) {
      try {
        const buf = fs.readFileSync(tracePath)
        const slice = buf.subarray(Math.min(traceStartBytes, buf.length)).toString('utf8')
        for (const line of slice.split('\n')) {
          if (!line.includes('persistence.session-write')) {
            continue
          }
          const evt = JSON.parse(line)
          if (evt?.name !== 'persistence.session-write') {
            continue
          }
          const a = evt.attributes ?? {}
          sessionWrites.total += 1
          if (a['session.rejectedForeign']) {
            sessionWrites.rejectedForeign += 1
          }
          const key = `${a['session.op'] ?? '?'}:${a['session.partitionKind'] ?? '?'}:${a['window.kind'] ?? 'main'}:${a['session.outcome'] ?? '?'}${a['session.rejectedForeign'] ? ':foreign' : ''}`
          sessionWrites.byKey[key] = (sessionWrites.byKey[key] ?? 0) + 1
        }
      } catch {}
    }
    return {
      openWindowCount: allClients.length,
      windows: windowInfos.map((w) => ({
        windowKey: w.windowKey,
        windowKind: w.windowKind,
        injectedCount: w.injectedCount
      })),
      pairedHosts: pairedBundle.pairedHosts,
      sampleCount: samples.length,
      spilledSampleCount: spilledSamples.length,
      pairedTicks,
      spilledRewrites,
      localEdits,
      errors,
      sessionWrites
    }
  } finally {
    for (const client of extraClients) {
      try {
        client.close()
      } catch {}
    }
    for (const windowKey of openedTempWindows) {
      await app.rendererClient
        .evalJson(
          `(async () => window.api.runtime.call({
            method: 'window.release',
            params: { windowKey: ${JSON.stringify(windowKey)} }
          }).catch(() => null))()`,
          { timeoutMs: 15_000 }
        )
        .catch(() => {})
    }
  }
}
