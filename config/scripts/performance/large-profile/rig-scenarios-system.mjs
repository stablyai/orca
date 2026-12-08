// System, paired-client, SSH-all, bulk-delete, and repo-removal scenarios for the large-profile perf rig.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { waitForLocalWorktrees } from './rig-scenarios.mjs'

/** Disconnects then reconnects all configured SSH host partitions simultaneously. */
export async function runScenarioSshAllReconnect(app) {
  const targetIds = await app.rendererClient.evalJson(`(() => {
    const s = window.__store?.getState?.();
    const ids = (s?.sshTargets ?? []).map((t) => t?.id).filter(Boolean);
    return ids.length > 0 ? ids : ['remote-host-1','remote-host-2','remote-host-3','remote-host-4','remote-host-5','remote-host-6','remote-host-7'];
  })()`)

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
        const ids = ${JSON.stringify(targetIds)};
        const t0 = performance.now();
        for (const status of ['disconnected', 'connecting', 'connected']) {
          for (const targetId of ids) {
            sendAll('ssh:stateChanged', { targetId, status, error: null });
          }
          await new Promise((r) => setTimeout(r, 300));
        }
        return { ok: true, targetCount: ids.length, windowsNotified: wcs.length, broadcastMs: Math.round(performance.now() - t0) };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    })()`,
    { timeoutMs: 30_000 }
  )

  const rendererRecon = await app.rendererClient.evalJson(
    `(async () => {
      const store = window.__store;
      const t0 = performance.now();
      await store.getState().fetchRepos?.({ runtimeEnvironmentId: null }).catch(() => {});
      await store.getState().fetchAllWorktrees?.({ requireAuthoritative: false }).catch(() => {});
      const remoteRepos = (store.getState().repos ?? []).filter(
        (r) => typeof r.executionHostId === 'string' && r.executionHostId.startsWith('ssh:')
      );
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      await new Promise((r) => setTimeout(r, 300));
      return {
        remoteReposCount: remoteRepos.length,
        reconcileMs: Math.round(performance.now() - t0)
      };
    })()`,
    { timeoutMs: 60_000 }
  )

  return { targetIds, mainBroadcast, rendererRecon }
}

/** Triggers powerMonitor suspend -> resume + unlock-screen in main and waits for wake reactions. */
export async function runScenarioSystemSleepWake(app) {
  const mainResult = await app.mainClient.evalJson(
    `(async () => {
      try {
        const electron = process.mainModule?.require?.('electron') ?? require('electron');
        const pm = electron.powerMonitor;
        const suspendListeners = pm.listenerCount('suspend');
        const resumeListeners = pm.listenerCount('resume');
        const unlockListeners = pm.listenerCount('unlock-screen');
        const t0 = performance.now();
        pm.emit('suspend');
        await new Promise((r) => setTimeout(r, 500));
        pm.emit('resume');
        pm.emit('unlock-screen');
        await new Promise((r) => setTimeout(r, 2000));
        return {
          ok: true,
          suspendListeners,
          resumeListeners,
          unlockListeners,
          elapsedMs: Math.round(performance.now() - t0)
        };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    })()`,
    { timeoutMs: 30_000 }
  )
  await app.rendererClient
    .evalJson(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`)
    .catch(() => {})
  return mainResult
}

function sendUnixRpc(endpoint, authToken, method, params, timeoutMs = 20_000) {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now()
    const id = `rig-${method}-${startedAt}-${Math.random().toString(16).slice(2, 8)}`
    const socket = net.createConnection(endpoint)
    let buf = ''
    let settled = false
    const done = (err, val) => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      try {
        socket.destroy()
      } catch {}
      if (err) {
        reject(err)
      } else {
        resolve(val)
      }
    }
    const timer = setTimeout(() => done(new Error(`Unix RPC timeout for ${method}`)), timeoutMs)
    timer.unref?.()
    socket.setEncoding('utf8')
    socket.on('error', (err) => done(err))
    socket.on('data', (chunk) => {
      buf += String(chunk)
      const idx = buf.indexOf('\n')
      if (idx !== -1) {
        const line = buf.slice(0, idx)
        try {
          const parsed = JSON.parse(line)
          done(null, {
            ok: Boolean(parsed?.ok),
            error: parsed?.error ?? null,
            bytes: Buffer.byteLength(line, 'utf8'),
            ms: Date.now() - startedAt
          })
        } catch (err) {
          done(err)
        }
      }
    })
    socket.on('connect', () => {
      const payload = JSON.stringify({
        id,
        authToken,
        method,
        ...(params !== undefined ? { params } : {})
      })
      socket.write(`${payload}\n`)
    })
  })
}

/** Connects as a local paired client over Unix RPC + runtime subscriptions and reads full snapshots. */
export async function runScenarioPairedClientSnapshot(app, { userDataDir }) {
  const metaPath = path.join(userDataDir, 'orca-runtime.json')
  const unixCalls = {}
  if (fs.existsSync(metaPath)) {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'))
    const transport =
      (Array.isArray(meta.transports)
        ? meta.transports.find((t) => t.kind === 'unix' || t.kind === 'named-pipe')
        : null) ?? meta.transport
    if (transport?.endpoint && meta.authToken) {
      const methods = [
        ['repo.list', undefined],
        ['worktree.list', undefined],
        ['session.tabs.listAll', undefined],
        ['ui.get', undefined],
        ['settings.get', undefined],
        ['layout.getRemoteSnapshots', undefined]
      ]
      for (const [method, params] of methods) {
        unixCalls[method] = await sendUnixRpc(
          transport.endpoint,
          meta.authToken,
          method,
          params
        ).catch((e) => ({ ok: false, error: String(e), bytes: 0, ms: 0 }))
      }
    }
  }

  // Also read the two heavy streaming snapshots (paired desktop layout + phone session tabs inventory).
  const streamSnapshots = await app.rendererClient.evalJson(
    `(async () => {
      const readStream = async (method, params, maxWaitMs) => {
        const t0 = performance.now();
        let frames = 0;
        let bytes = 0;
        let firstFrameMs = null;
        let gotSnapshot = false;
        let lastType = null;
        let handle = null;
        try {
          await new Promise(async (resolve, reject) => {
            let settleTimer = null;
            const finish = () => {
              clearTimeout(hardTimer);
              clearTimeout(settleTimer);
              resolve();
            };
            const hardTimer = setTimeout(finish, maxWaitMs);
            try {
              handle = await window.api.runtime.subscribe({ method, params }, (resp) => {
                frames += 1;
                if (firstFrameMs === null) firstFrameMs = Math.round(performance.now() - t0);
                try { bytes += JSON.stringify(resp)?.length ?? 0; } catch {}
                const t = resp?.result?.type ?? null;
                lastType = t;
                if (t === 'snapshot') {
                  gotSnapshot = true;
                  finish();
                  return;
                }
                if (t === 'end' || resp?.ok === false) {
                  finish();
                  return;
                }
                clearTimeout(settleTimer);
                settleTimer = setTimeout(finish, 400);
              });
            } catch (err) {
              clearTimeout(hardTimer);
              reject(err);
            }
          });
        } finally {
          try { handle?.unsubscribe?.(); } catch {}
        }
        return {
          frames,
          bytes,
          firstFrameMs,
          gotSnapshot,
          lastType,
          totalMs: Math.round(performance.now() - t0)
        };
      };

      const layoutSub = await readStream('layout.subscribe', {}, 15_000).catch((e) => ({ error: String(e) }));
      const tabsSub = await readStream('session.tabs.subscribeAll', {}, 15_000).catch((e) => ({ error: String(e) }));
      return { layoutSubscribe: layoutSub, sessionTabsSubscribeAll: tabsSub };
    })()`,
    { timeoutMs: 45_000 }
  )

  return { unixCalls, streamSnapshots }
}

/**
 * Deletes 55 real non-main local worktrees from the heaviest local repo (backing up & restoring
 * the repo + worktree directories via APFS CoW so the shared seed corpus is left intact).
 */
export async function runScenarioBulkWorktreeDelete(app, { outDir }) {
  await waitForLocalWorktrees(app)
  const targetInfo = await app.rendererClient.evalJson(`(() => {
    const s = window.__store.getState();
    const localRepos = (s.repos ?? []).filter((r) => !r.executionHostId || r.executionHostId === 'local');
    const ranked = localRepos
      .map((r) => ({
        repo: r,
        nonMain: (s.worktreesByRepo?.[r.id] ?? []).filter((w) => w && w.path !== r.path)
      }))
      .filter((x) => x.nonMain.length >= 55)
      .sort((a, b) => b.nonMain.length - a.nonMain.length);
    const pick = ranked[0];
    if (!pick) return null;
    const wtPaths = pick.nonMain.slice(0, 55);
    return {
      repoId: pick.repo.id,
      repoPath: pick.repo.path,
      displayName: pick.repo.displayName,
      wtParentDir: wtPaths[0]?.path ? wtPaths[0].path.split('/').slice(0, -1).join('/') : null,
      worktrees: wtPaths.map((w) => ({ id: w.id, path: w.path }))
    };
  })()`)

  if (!targetInfo || !targetInfo.worktrees?.length) {
    return { skipped: true, reason: 'no local repo with >= 55 non-main worktrees' }
  }

  const backupBase = path.join(outDir, 'corpus-backup-bulk-delete')
  const repoBackup = path.join(backupBase, 'repo')
  const wtBackup = path.join(backupBase, 'wt')
  const hasRepoDir = targetInfo.repoPath && fs.existsSync(targetInfo.repoPath)
  const hasWtDir = targetInfo.wtParentDir && fs.existsSync(targetInfo.wtParentDir)

  const cowCopy = (src, dst) => {
    fs.mkdirSync(path.dirname(dst), { recursive: true })
    if (process.platform === 'darwin') {
      execFileSync('cp', ['-cR', src, dst], { stdio: 'ignore' })
    } else {
      fs.cpSync(src, dst, { recursive: true })
    }
  }

  if (hasRepoDir) {
    fs.rmSync(backupBase, { recursive: true, force: true })
    cowCopy(targetInfo.repoPath, repoBackup)
    if (hasWtDir) {
      cowCopy(targetInfo.wtParentDir, wtBackup)
    }
  }

  try {
    return await app.rendererClient.evalJson(
      `(async () => {
        const store = window.__store;
        const targets = ${JSON.stringify(targetInfo.worktrees)};
        const tAll = performance.now();
        const perMs = [];
        let succeeded = 0;
        let failed = 0;
        const errors = [];
        let cursor = 0;
        const workers = Array.from({ length: 4 }, async () => {
          while (cursor < targets.length) {
            const wt = targets[cursor++];
            const t0 = performance.now();
            try {
              const res = await store.getState().removeWorktree(
                { id: wt.id, executionHostId: 'local' },
                true,
                { skipArchive: true }
              );
              if (res?.ok !== false) succeeded += 1;
              else {
                failed += 1;
                if (errors.length < 3) errors.push(res?.error ?? 'ok:false');
              }
            } catch (err) {
              failed += 1;
              if (errors.length < 3) errors.push(String(err));
            }
            perMs.push(Math.round((performance.now() - t0) * 10) / 10);
          }
        });
        await Promise.all(workers);
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        await new Promise((r) => setTimeout(r, 400));
        perMs.sort((a, b) => a - b);
        return {
          repoId: ${JSON.stringify(targetInfo.repoId)},
          displayName: ${JSON.stringify(targetInfo.displayName)},
          attempted: targets.length,
          succeeded,
          failed,
          sampleErrors: errors,
          totalMs: Math.round(performance.now() - tAll),
          p50Ms: perMs[Math.floor(perMs.length * 0.5)] ?? 0,
          maxMs: perMs[perMs.length - 1] ?? 0
        };
      })()`,
      { timeoutMs: 120_000 }
    )
  } finally {
    if (hasRepoDir && fs.existsSync(repoBackup)) {
      fs.rmSync(targetInfo.repoPath, { recursive: true, force: true })
      cowCopy(repoBackup, targetInfo.repoPath)
    }
    if (hasWtDir && fs.existsSync(wtBackup)) {
      fs.rmSync(targetInfo.wtParentDir, { recursive: true, force: true })
      cowCopy(wtBackup, targetInfo.wtParentDir)
    }
    fs.rmSync(backupBase, { recursive: true, force: true })
  }
}

/** Removes a heavy local repo with 100+ worktrees (metadata/layout/session teardown; does not touch disk repo). */
export async function runScenarioRepoRemoval(app) {
  await waitForLocalWorktrees(app)
  return app.rendererClient.evalJson(
    `(async () => {
      const store = window.__store;
      const s = store.getState();
      const localRepos = (s.repos ?? []).filter((r) => !r.executionHostId || r.executionHostId === 'local');
      const ranked = localRepos
        .map((r) => ({
          repo: r,
          wtCount: (s.worktreesByRepo?.[r.id] ?? []).length
        }))
        .filter((x) => x.wtCount >= 100)
        .sort((a, b) => b.wtCount - a.wtCount);
      const pick = ranked[1] ?? ranked[0];
      if (!pick) return { skipped: true, reason: 'no local repo with >= 100 worktrees' };
      const totalBefore = Object.values(s.worktreesByRepo ?? {}).reduce((a, b) => a + (Array.isArray(b) ? b.length : 0), 0);
      const t0 = performance.now();
      await store.getState().removeProject(pick.repo.id, { hostId: 'local' });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      await new Promise((r) => setTimeout(r, 500));
      const elapsedMs = Math.round(performance.now() - t0);
      const after = store.getState();
      const totalAfter = Object.values(after.worktreesByRepo ?? {}).reduce((a, b) => a + (Array.isArray(b) ? b.length : 0), 0);
      return {
        repoId: pick.repo.id,
        displayName: pick.repo.displayName,
        repoWorktrees: pick.wtCount,
        totalWorktreesBefore: totalBefore,
        totalWorktreesAfter: totalAfter,
        elapsedMs
      };
    })()`,
    { timeoutMs: 90_000 }
  )
}
