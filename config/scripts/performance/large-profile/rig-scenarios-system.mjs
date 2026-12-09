// System, paired-client, SSH-all, bulk-delete, and repo-removal scenarios for the large-profile perf rig.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { waitForLocalWorktrees } from './rig-scenarios.mjs'
import { assertSafeGeneratedDir, safeResetGeneratedDir } from './rig-safety.mjs'

export { runScenarioPairedHostUpdates } from './rig-scenario-paired-host.mjs'

const SCRATCH_MARKER = '.orca-large-profile-scratch-marker'
const GIT_EXEC_TIMEOUT_MS = 30_000

function isStrictlyInside(candidate, baseDir) {
  const rel = path.relative(path.resolve(baseDir), path.resolve(candidate))
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

function gitIsolated(cwd, args) {
  execFileSync('git', args, {
    cwd,
    stdio: 'ignore',
    timeout: GIT_EXEC_TIMEOUT_MS,
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: os.devNull,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_DIR: undefined,
      GIT_WORK_TREE: undefined,
      GIT_INDEX_FILE: undefined,
      GIT_COMMON_DIR: undefined
    }
  })
}

/** Disconnects then reconnects all configured SSH host partitions using the real ssh:state-changed channel. */
export async function runScenarioSshAllReconnect(app) {
  const targetIds = await app.rendererClient.evalJson(`(async () => {
    try {
      const targets = await window.api.ssh.listTargets();
      const ids = (Array.isArray(targets) ? targets : []).map((t) => t?.id).filter(Boolean);
      if (ids.length > 0) return ids;
    } catch {}
    const s = window.__store?.getState?.();
    const states = s?.sshConnectionStates;
    const stateIds = typeof states?.keys === 'function' ? [...states.keys()] : Object.keys(states ?? {});
    if (stateIds.length > 0) return stateIds;
    return ['remote-host-1','remote-host-2','remote-host-3','remote-host-4','remote-host-5','remote-host-6','remote-host-7'];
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
            sendAll('ssh:state-changed', {
              targetId,
              state: {
                targetId,
                status,
                error: null,
                reconnectAttempt: 0,
                providerEpoch: null
              }
            });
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
      const ids = ${JSON.stringify(targetIds)};
      const t0 = performance.now();
      await store.getState().fetchRepos?.({ runtimeEnvironmentId: null }).catch(() => {});
      await store.getState().fetchAllWorktrees?.({ requireAuthoritative: false }).catch(() => {});
      const remoteRepos = (store.getState().repos ?? []).filter(
        (r) => typeof r.executionHostId === 'string' && r.executionHostId.startsWith('ssh:')
      );
      const states = store.getState().sshConnectionStates;
      const verifiedConnectedCount = ids.filter((id) => {
        const entry = typeof states?.get === 'function' ? states.get(id) : states?.[id];
        return entry?.status === 'connected';
      }).length;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      await new Promise((r) => setTimeout(r, 300));
      return {
        remoteReposCount: remoteRepos.length,
        verifiedConnectedCount,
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
 * Prepares a per-run scratch git repo + 55 real worktrees strictly inside <outDir>/bulk-delete-scratch
 * and registers them in the live app, so bulk-worktree-delete never mutates the shared seed corpus.
 */
export async function prepareBulkWorktreeDelete(app, { outDir, count = 55 }) {
  await waitForLocalWorktrees(app)
  const scratchDir = path.join(outDir, 'bulk-delete-scratch')
  safeResetGeneratedDir(scratchDir, [SCRATCH_MARKER], { label: 'bulk-delete-scratch' })
  const realScratch = fs.realpathSync(scratchDir)
  const repoPath = path.join(realScratch, 'repo')
  const wtRoot = path.join(realScratch, 'wt')
  fs.mkdirSync(path.join(repoPath, 'src'), { recursive: true })
  fs.mkdirSync(wtRoot, { recursive: true })

  gitIsolated(realScratch, ['init', '-q', '-b', 'main', repoPath])
  gitIsolated(repoPath, ['config', 'user.email', 'perf-rig@example.invalid'])
  gitIsolated(repoPath, ['config', 'user.name', 'Perf Rig'])
  fs.writeFileSync(path.join(repoPath, 'README.md'), '# bulk-delete-scratch\n')
  fs.writeFileSync(path.join(repoPath, 'src', 'index.ts'), 'export const scratch = true\n')
  gitIsolated(repoPath, ['add', '-A'])
  gitIsolated(repoPath, ['commit', '-q', '-m', 'init'])

  const wtPaths = []
  for (let i = 1; i <= count; i += 1) {
    const branch = `bulk-del-${String(i).padStart(4, '0')}`
    const wtPath = path.join(wtRoot, branch)
    gitIsolated(repoPath, ['worktree', 'add', '-q', '-b', branch, wtPath, 'main'])
    wtPaths.push(wtPath)
  }

  const registered = await app.rendererClient.evalJson(
    `(async () => {
      const store = window.__store;
      const repoPath = ${JSON.stringify(repoPath)};
      const wtPaths = ${JSON.stringify(wtPaths)};
      const addRes = await window.api.repos.add({ path: repoPath, kind: 'git', displayName: 'bulk-delete-scratch' });
      const repo = addRes?.repo;
      if (!repo?.id) return { ok: false, error: addRes?.error ?? 'repos:add failed' };
      await window.api.repos.update({
        repoId: repo.id,
        updates: {
          externalWorktreeVisibility: 'show',
          importedExternalWorktreePaths: wtPaths,
          externalWorktreeInboxBaselinePaths: wtPaths
        }
      });
      await store.getState().fetchRepos?.({ runtimeEnvironmentId: null });
      await store.getState().fetchWorktrees?.(repo.id);
      const listed = (store.getState().worktreesByRepo?.[repo.id] ?? []).filter((w) => w && w.path !== repo.path);
      // Seed one terminal tab per scratch worktree so deletion exercises layout/session teardown too.
      for (const wt of listed) {
        store.getState().createTab?.(wt.id);
      }
      await new Promise((r) => setTimeout(r, 350));
      return {
        ok: true,
        repoId: repo.id,
        displayName: repo.displayName,
        worktrees: listed.map((w) => ({ id: w.id, path: w.path }))
      };
    })()`,
    { timeoutMs: 60_000 }
  )

  if (!registered?.ok || !registered.worktrees?.length) {
    throw new Error(`prepareBulkWorktreeDelete failed: ${JSON.stringify(registered)}`)
  }
  for (const wt of registered.worktrees) {
    if (!isStrictlyInside(wt.path, wtRoot)) {
      throw new Error(`Refusing bulk delete target outside scratch dir: ${wt.path}`)
    }
  }
  return { scratchDir: realScratch, wtRoot, ...registered }
}

/** Deletes the 55 prepared scratch worktrees inside the full-scale live profile. */
export async function runScenarioBulkWorktreeDelete(app, prepared) {
  if (!prepared?.worktrees?.length) {
    return { skipped: true, reason: 'no prepared bulk-delete targets' }
  }
  for (const wt of prepared.worktrees) {
    if (!isStrictlyInside(wt.path, prepared.wtRoot)) {
      throw new Error(`Refusing bulk delete target outside scratch dir: ${wt.path}`)
    }
  }
  return app.rendererClient.evalJson(
    `(async () => {
      const store = window.__store;
      const targets = ${JSON.stringify(prepared.worktrees)};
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
      // Wait past the 150ms session-write debounce so switch-off persistence lands inside the window.
      await new Promise((r) => setTimeout(r, 350));
      perMs.sort((a, b) => a - b);
      return {
        repoId: ${JSON.stringify(prepared.repoId)},
        displayName: ${JSON.stringify(prepared.displayName)},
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
}

/** Safely deletes the per-run bulk-delete scratch directory after containment & marker verification. */
export function cleanupBulkWorktreeDelete({ outDir }) {
  const scratchDir = path.join(outDir, 'bulk-delete-scratch')
  if (!fs.existsSync(scratchDir)) {
    return
  }
  if (!isStrictlyInside(scratchDir, outDir)) {
    throw new Error(`Refusing to clean scratch dir outside outDir: ${scratchDir}`)
  }
  assertSafeGeneratedDir(scratchDir, [SCRATCH_MARKER], { label: 'bulk-delete-scratch' })
  fs.rmSync(scratchDir, { recursive: true, force: true })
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
      // Prefer the second-heaviest repo so repo-001 stays available for any active-tab references.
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
