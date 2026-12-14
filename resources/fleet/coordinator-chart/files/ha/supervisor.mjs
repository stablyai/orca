// HA coordinator supervisor: one leader per Lease term runs
// `orca serve` on a local copy of user data; Litestream ships its SQLite to the replica store under epoch-<term>;
// standbys restore the latest term's copy when they win the Lease. The leader fences itself (kills orca, exits 86)
// once it can't renew before the deadline, so it stops before anyone else may lead.
import { createHash } from 'node:crypto'
import { readdir, rm, watch, access } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'
import { writeFileSync } from 'node:fs'
import { inClusterApi, KubeApiError } from './k8s-api.mjs'
import { LeaseElection, LeaseLostError, REPLICA_DBS_ANNOTATION, REPLICA_EPOCH_ANNOTATION } from './lease-election.mjs'
import { discoverDatabases, replicasPresent, restoreDatabases, snapshotOnce, writeReplicateConfig } from './replica.mjs'
import { collectStateFiles, restoreStateFiles, StateSecret, StaleStateError, unclassifiedEntries } from './state-files.mjs'
import { killNow, readJson, startChild, stopChild, tcpAnswers, writeFileAtomic } from './children.mjs'
import { startHealthServer } from './health.mjs'
import { isSeeded, mayLead, prepareUserData, SEEDED_ANNOTATION } from './first-term.mjs'
import { LeaderEndpoint } from './endpoint-slice.mjs'
import { checkLocalPrerequisites, ConfigError, EXIT_CONFIG, EXIT_SELF_FENCE, readConfig } from './config.mjs'

const log = (message) => console.log(`[ha] ${new Date().toISOString()} ${message}`)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const mono = () => performance.now()
const HEARTBEAT_HORIZON_MS = 2_500

/** Runs fn every ms, never two at once: a slow API call delays the next run instead of racing it. */
function repeat(fn, ms) {
  const next = () =>
    setTimeout(async () => {
      try {
        await fn()
      } catch (error) {
        log(`periodic task failed: ${error.message}`)
      }
      next()
    }, ms).unref()
  next()
}

const state = { role: 'standby', epoch: undefined, litestream: undefined, stopping: false, reconfiguring: false, config: undefined }

/** orca runs in its own container (no token, no store keys); a lease file naming no time left stops it within
 *  half a second, and it can't send one more host call meanwhile. */
function revokeLeaseFile() {
  if (state.config && state.epoch !== undefined) {
    try {
      writeFileSync(state.config.leaseFile, `${JSON.stringify({ epoch: state.epoch, renewDeadlineUnixMs: 1 })}\n`)
    } catch (error) {
      console.error(`[ha] could not revoke the lease file: ${error.message}`)
    }
  }
}

function fence(reason) {
  log(`FENCE term ${state.epoch}: ${reason}; revoking orca's lease, killing litestream, exiting ${EXIT_SELF_FENCE}`)
  revokeLeaseFile()
  killNow(state.litestream)
  process.exit(EXIT_SELF_FENCE)
}

class PromotionAborted extends Error {}

/** SIGTERM during a promotion stops it at the next step; the shutdown then releases the Lease. */
function abortIfStopping() {
  if (state.stopping) {
    throw new PromotionAborted('stopping during promotion')
  }
}

const exists = (path) => access(path).then(() => true, () => false)

/** A standby starts clean: wait until an orca of an earlier term in this pod is gone, then drop its files. */
async function settleEarlierTerm(config) {
  const go = await readJson(`${config.runDir}/go.json`)
  if (go?.epoch !== undefined && !(await exists(`${config.runDir}/exited-${go.epoch}.json`))) {
    state.epoch = go.epoch
    revokeLeaseFile()
    state.epoch = undefined
    const until = mono() + 20_000
    while (mono() < until && !(await exists(`${config.runDir}/exited-${go.epoch}.json`)) && (await tcpAnswers(config.servePort))) {
      await sleep(250)
    }
  }
  for (const name of await readdir(config.runDir).catch(() => [])) {
    if (name === 'go.json' || name.startsWith('exited-') || name.startsWith('announce') || name.startsWith('lease.json') || name.startsWith('status.json') || name.startsWith('handed-over')) {
      await rm(`${config.runDir}/${name}`, { force: true })
    }
  }
}

/** Tells orca which state the next leader would restore, as sha256 per file (it waits on this before answering an
 *  install link, so a used link never comes back after a takeover). */
let lastHandover
async function writeHandover(config, files) {
  const hashes = Object.fromEntries(Object.entries(files).map(([path, b64]) => [path, createHash('sha256').update(Buffer.from(b64, 'base64')).digest('hex')]))
  const text = `${JSON.stringify({ epoch: state.epoch, files: hashes })}\n`
  if (text !== lastHandover) {
    await writeFileAtomic(config.handoverFile, text, 0o644)
    lastHandover = text
  }
}

/**
 * The Lease, the state Secret and the leader EndpointSlice are pre-created (no create rights): all must exist and be
 * readable. Missing or forbidden refuses startup; an unreachable API server (a partition) is waited out as a standby.
 */
async function checkApiAccess(api, config) {
  for (const path of [
    `/apis/coordination.k8s.io/v1/namespaces/${config.namespace}/leases/${config.leaseName}`,
    `/api/v1/namespaces/${config.namespace}/secrets/${config.stateSecret}`,
    `/apis/discovery.k8s.io/v1/namespaces/${config.namespace}/endpointslices/${config.endpointSlice}`
  ]) {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await api('GET', path)
        break
      } catch (error) {
        if (error instanceof KubeApiError && error.status < 500) {
          throw new ConfigError(`HA coordinator refuses to start: cannot read ${path} (${error.message}).`)
        }
        if (attempt === 1 || attempt % 15 === 0) {
          log(`Kubernetes API unreachable (${error.message}); waiting as a standby`)
        }
        await sleep(config.retryPeriodMs)
      }
    }
  }
}

async function identityPresent(api, config) {
  try {
    const secret = await api('GET', `/api/v1/namespaces/${config.namespace}/secrets/${config.identitySecret}`)
    return Object.keys(secret?.data ?? {}).length > 0
  } catch {
    return false
  }
}

function startRenewing(election, config, annotations) {
  let lastRenewOk = mono()
  // orca's deadline is the renew deadline, but never more than 2.5 s ahead: the file is rewritten every 500 ms, so
  // if this supervisor dies (and with it litestream) orca stops accepting work within 2.5 s.
  const writeLeaseFile = () => {
    const leaseLeftMs = lastRenewOk + config.renewDeadlineMs - mono()
    return writeFileAtomic(
      config.leaseFile,
      `${JSON.stringify({ epoch: state.epoch, renewDeadlineUnixMs: Date.now() + Math.min(leaseLeftMs, HEARTBEAT_HORIZON_MS) })}\n`
    )
  }
  setInterval(() => {
    writeLeaseFile().catch((error) => log(`lease file write failed: ${error.message}`))
  }, 500).unref()
  // One renewal at a time (timer, re-check, promotion): two CAS writes of one leader must not race each other.
  let queue = Promise.resolve()
  const renew = () => {
    const run = queue.then(async () => {
      await election.renew(annotations())
      lastRenewOk = mono()
      await writeLeaseFile()
    })
    queue = run.catch(() => {})
    return run
  }
  const renewOnce = async () => {
    try {
      await renew()
    } catch (error) {
      if (error instanceof LeaseLostError) {
        fence(error.message)
      }
      log(`renew failed (${error.message}); deadline in ${Math.round(lastRenewOk + config.renewDeadlineMs - mono())} ms`)
    }
  }
  setInterval(() => {
    if (mono() - lastRenewOk > config.renewDeadlineMs) {
      fence('renew deadline passed')
    }
  }, 200).unref()
  repeat(renewOnce, config.retryPeriodMs)
  // orca asks for an immediate re-read when a host claims a newer term.
  ;(async () => {
    try {
      for await (const event of watch(config.runDir)) {
        if (event.filename === 'lease.json.recheck') {
          log('lease re-check requested by orca')
          await renewOnce()
        }
      }
    } catch (error) {
      log(`re-check watch stopped: ${error.message}`)
    }
  })()
  return writeLeaseFile().then(() => renew)
}

async function waitForReplicas(config, databases) {
  const until = mono() + 60_000
  while (mono() < until) {
    if (await replicasPresent({ litestream: config.litestream, store: config.replica, epoch: state.epoch, databases })) {
      return
    }
    await sleep(1000)
  }
  throw new Error('replicas did not appear in the store within 60 s')
}

function startLitestream(config) {
  state.litestream = startChild('litestream', config.litestream, ['replicate', '-config', config.litestreamConfig], process.env, ({ code, signal }) => {
    if (!state.stopping && !state.reconfiguring && state.role === 'leader') {
      fence(`litestream exited (${signal ?? code}); the store would stop receiving changes`)
    }
  })
}

async function promote(api, election, config) {
  const started = mono()
  const lease = election.held
  const from = {
    epoch: Number(lease.metadata?.annotations?.[REPLICA_EPOCH_ANNOTATION] ?? 0),
    databases: JSON.parse(lease.metadata?.annotations?.[REPLICA_DBS_ANNOTATION] ?? '[]')
  }
  if (from.epoch > 0 && !(await identityPresent(api, config))) {
    throw new ConfigError('a replica exists but the identity Secret is empty: refusing to start with a new identity')
  }
  // Renew from the first moment: a slow restore must not let the term lapse. Annotations change only once this
  // term's copy exists in the store.
  const term = { annotations: {}, replicated: [] }
  const renew = await startRenewing(election, config, () => term.annotations)
  const stateSecret = new StateSecret({ api, namespace: config.namespace, name: config.stateSecret })
  const restored = await restoreTerm(config, stateSecret, from, started)
  abortIfStopping()
  await publishTerm(config, stateSecret, term, renew, restored)
  await superviseTerm(api, election, config, stateSecret, term, started)
}

/** Restore: claims the state Secret and rebuilds user data from the previous term's copy (the first term keeps
 *  this volume to seed the store). Returns the handed-over files. */
async function restoreTerm(config, stateSecret, from, started) {
  const seeded = isSeeded(await stateSecret.read())
  if (!mayLead({ seeded, podName: config.identity })) {
    throw new Error('the replica store is not seeded yet: only replica 0 (the volume a single coordinator used) may lead first')
  }
  const files = await stateSecret.claim(state.epoch)
  abortIfStopping()
  if (seeded) {
    await prepareUserData(config.userData, { seeded })
    if (from.epoch > 0) {
      await restoreDatabases({ litestream: config.litestream, store: config.replica, epoch: from.epoch, userData: config.userData, databases: from.databases })
    }
    await restoreStateFiles(config.userData, files)
    log(`term ${state.epoch}: restored ${from.databases.length} databases from term ${from.epoch || 'none'} and ${Object.keys(files).length} state files in ${Math.round(mono() - started)} ms`)
  } else {
    // The first term: this volume (maybe a single coordinator's) is the only copy; it seeds the store as it is.
    log(`term ${state.epoch}: seeding the replica store from this replica's volume`)
  }
  return { seeded, files }
}

/** Publish: ships this term's databases, points the Lease at them and hands over state files, then releases orca.
 *  A failure here leaves orca unreleased; the caller's shutdown stops litestream and releases the Lease. */
async function publishTerm(config, stateSecret, term, renew, { seeded, files }) {
  term.replicated = await discoverDatabases(config.userData)
  if (term.replicated.length > 0) {
    await writeReplicateConfig(config.litestreamConfig, config.replica, state.epoch, config.userData, term.replicated)
    await snapshotOnce({ litestream: config.litestream, configPath: config.litestreamConfig })
    startLitestream(config)
    await waitForReplicas(config, term.replicated)
  }
  abortIfStopping()
  // From here a takeover restores this term's copy.
  if (term.replicated.length > 0) {
    term.annotations = { [REPLICA_EPOCH_ANNOTATION]: String(state.epoch), [REPLICA_DBS_ANNOTATION]: JSON.stringify(term.replicated) }
    await renew()
  }
  if (seeded) {
    await writeHandover(config, files)
  } else {
    // Only now may other replicas lead and standbys drop their local copies.
    const seedFiles = await collectStateFiles(config.userData)
    await stateSecret.publish(state.epoch, seedFiles)
    await stateSecret.markSeeded(state.epoch, SEEDED_ANNOTATION)
    await writeHandover(config, seedFiles)
    log(`term ${state.epoch}: replica store seeded (${term.replicated.length} databases, ${Object.keys(seedFiles).length} state files)`)
  }
  // The orca container waits for this file; it starts orca for this term only.
  await writeFileAtomic(`${config.runDir}/go.json`, `${JSON.stringify({ epoch: state.epoch })}\n`, 0o644)
}

/** Supervise: leads the term; hands over when orca exits, keeps publishing state and follows new databases. */
async function superviseTerm(api, election, config, stateSecret, term, started) {
  setInterval(async () => {
    const exited = await readJson(`${config.runDir}/exited-${state.epoch}.json`)
    if (!exited || state.stopping) {
      return
    }
    if (exited.code === EXIT_SELF_FENCE) {
      fence('orca fenced itself')
    }
    log(`orca exited (${exited.code}); handing over`)
    void shutdown(api, election, config, 1)
  }, 500).unref()
  state.role = 'leader'
  routeWhileLeading(api, config)
  const since = new Date().toISOString()
  await writeStatus(config, since)
  setInterval(() => void writeStatus(config, since), 5_000).unref()
  log(`term ${state.epoch}: leader, orca released ${Math.round(mono() - started)} ms after winning the Lease`)
  repeat(() => publishState(config, stateSecret), 1000)
  setInterval(() => void followDatabases(config, term), 5_000).unref()
  const known = new Set(term.replicated.map((db) => db.split('/')[0]))
  const unclassified = await unclassifiedEntries(config.userData, known)
  if (unclassified.length > 0) {
    log(`user-data entries neither replicated nor handed over: ${unclassified.join(', ')}`)
  }
}

/** Hands over non-SQLite state. */
async function publishState(config, stateSecret) {
  let files
  try {
    files = await collectStateFiles(config.userData)
    await stateSecret.publish(state.epoch, files)
    await writeHandover(config, files)
  } catch (error) {
    if (error instanceof StaleStateError) {
      fence(error.message)
    }
    // Oversized or unwritable: keep serving with the last handed-over state (a takeover would restore that);
    // logged every time so it is noticed, never a reason to step down.
    const pending = files ? stateSecret.changedSince(files) : []
    log(`state publish failed: ${error.message}; a takeover now would miss changes to: ${pending.join(', ') || 'unknown files'}`)
  }
}

/** Picks up databases orca creates later: restarts litestream on the new set and points the Lease at it. */
async function followDatabases(config, term) {
  // One reconfiguration at a time, never during a shutdown; `reconfiguring` (not `stopping`) tells the
  // litestream exit handler that this stop is intended.
  if (state.reconfiguring || state.stopping) {
    return
  }
  const found = await discoverDatabases(config.userData)
  if (found.join() === term.replicated.join()) {
    return
  }
  state.reconfiguring = true
  let restarted = () => {}
  state.reconfiguration = new Promise((resolve) => {
    restarted = resolve
  })
  try {
    log(`databases changed: ${found.join(', ')}`)
    await stopChild(state.litestream, 15_000)
    // Restart even when a shutdown began meanwhile: it waits for this, then for orca's last commits to ship.
    await writeReplicateConfig(config.litestreamConfig, config.replica, state.epoch, config.userData, found)
    // Seed new databases now (an idle one would otherwise never ship); a failure still restarts replication.
    await snapshotOnce({ litestream: config.litestream, configPath: config.litestreamConfig }).catch((error) =>
      log(`seeding the new databases failed: ${error.message}`)
    )
    startLitestream(config)
    restarted()
    if (state.stopping) {
      return
    }
    await waitForReplicas(config, found).catch((error) => fence(error.message))
    term.replicated = found
    term.annotations = { [REPLICA_EPOCH_ANNOTATION]: String(state.epoch), [REPLICA_DBS_ANNOTATION]: JSON.stringify(found) }
  } finally {
    restarted()
    state.reconfiguring = false
  }
}

/** Serving = leader, term announced to the hosts, orca answering. */
async function leaderVerdict(config) {
  if (state.role !== 'leader' || state.stopping) {
    return { ready: false, why: state.stopping ? 'stopping' : 'standby' }
  }
  const announced = await readJson(config.announceFile)
  if (announced?.epoch !== state.epoch) {
    return { ready: false, why: `term ${state.epoch} not yet announced to hosts` }
  }
  return (await tcpAnswers(config.servePort))
    ? { ready: true, why: `leader term ${state.epoch}` }
    : { ready: false, why: 'orca not answering' }
}

/** The fleet view's picture of this set (orca reads it through ORCA_COORDINATOR_STATUS_FILE). */
function writeStatus(config, since) {
  const status = {
    replicaId: config.identity,
    leader: config.identity,
    leaderSince: since,
    lastTakeoverAt: since,
    // Litestream reports no shipped position to a sidecar process; the sync interval (1 s) bounds it.
    replicaLagMs: null,
    epoch: state.epoch
  }
  return writeFileAtomic(config.statusFile, `${JSON.stringify(status)}\n`, 0o644).catch((error) => log(`status write failed: ${error.message}`))
}

function routeWhileLeading(api, config) {
  state.endpoint = new LeaderEndpoint({
    api,
    namespace: config.namespace,
    name: config.endpointSlice,
    service: config.service,
    podName: config.identity,
    podIp: config.podIp,
    nodeName: config.nodeName,
    ports: config.endpointPorts
  })
  repeat(async () => {
    if (state.stopping) {
      return
    }
    const verdict = await leaderVerdict(config)
    await state.endpoint.publish(verdict.ready).catch((error) => log(`endpoint update failed: ${error.message}`))
  }, 1000)
}

let shuttingDown

/** Runs once, whoever asks first (a signal, orca exiting, a failed promotion). */
function shutdown(api, election, config, code) {
  shuttingDown ??= stopAndHandOver(api, election, config, code)
  return shuttingDown
}

async function stopAndHandOver(api, election, config, code) {
  state.stopping = true
  await state.promotion?.catch(() => {})
  log(`stopping (term ${state.epoch ?? '-'})`)
  await state.endpoint?.publish(false).catch((error) => log(`endpoint withdraw failed: ${error.message}`))
  // Litestream must be running while orca's last commits land: let an in-flight reconfiguration restart it, and
  // restart it from the current config if it died.
  await state.reconfiguration
  if ((await exists(`${config.runDir}/go.json`)) && (await exists(config.litestreamConfig)) && (!state.litestream || state.litestream.exitCode !== null || state.litestream.signalCode !== null)) {
    log('litestream not running during the hand-over; restarting it for the final commits')
    startLitestream(config)
  }
  if (await exists(`${config.runDir}/go.json`)) {
    // A pod SIGTERM reached orca too and it stops on its own; any other reason (orca or a step failed) must stop it
    // here. Either way its last commits reach the store before the hand-over.
    if (code !== 0) {
      revokeLeaseFile()
    }
    const until = mono() + 25_000
    while (mono() < until && !(await exists(`${config.runDir}/exited-${state.epoch}.json`)) && (await tcpAnswers(config.servePort))) {
      await sleep(250)
    }
    revokeLeaseFile()
  }
  await stopChild(state.litestream, 12_000)
  if (election.held) {
    await election.release().catch((error) => log(`release failed: ${error.message}`))
  }
  process.exit(code)
}

async function main() {
  const config = readConfig(process.env)
  await checkLocalPrerequisites(config)
  const api = inClusterApi()
  await checkApiAccess(api, config)
  const election = new LeaseElection({ api, namespace: config.namespace, name: config.leaseName, identity: config.identity, leaseDurationMs: config.leaseDurationMs, monotonicMs: mono, wallMs: Date.now })
  // Ready = this replica is healthy (standby or leader), so rollouts and the PDB work; the EndpointSlice says who
  // serves (leaderVerdict).
  startHealthServer(config.healthPort, async () => ({ ready: !state.stopping, why: state.role }), () => leaderVerdict(config))
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => void shutdown(api, election, config, 0))
  }
  // A returning ex-leader never serves its own copy.
  state.config = config
  await settleEarlierTerm(config)
  const stateSecret = new StateSecret({ api, namespace: config.namespace, name: config.stateSecret })
  let seeded = isSeeded(await stateSecret.read())
  const local = await prepareUserData(config.userData, { seeded })
  log(`standby ${config.identity}, store ${config.replica.kind}, local copy ${local}${seeded ? '' : ' (store not seeded yet)'}`)
  while (!state.stopping) {
    if (!seeded) {
      seeded = isSeeded(await stateSecret.read().catch(() => undefined))
      if (seeded) {
        // Seeded by replica 0 meanwhile: this copy is stale from here on.
        await prepareUserData(config.userData, { seeded })
      }
    }
    // A pod being deleted never takes a new term; before seeding only replica 0 tries.
    const epoch =
      state.stopping || !mayLead({ seeded, podName: config.identity })
        ? undefined
        : await election.tryAcquire().catch((error) => log(`acquire failed: ${error.message}`))
    if (epoch !== undefined) {
      state.epoch = epoch
      log(`won the Lease: term ${epoch}`)
      state.promotion = promote(api, election, config)
      try {
        await state.promotion
      } catch (error) {
        if (!(error instanceof PromotionAborted)) {
          console.error(`[ha] promotion failed: ${error.message}`)
          await shutdown(api, election, config, error instanceof ConfigError ? EXIT_CONFIG : 1)
        }
      }
      return
    }
    await sleep(config.retryPeriodMs)
  }
}

main().catch((error) => {
  console.error(`[ha] ${error.message}`)
  revokeLeaseFile()
  killNow(state.litestream)
  process.exit(error instanceof ConfigError ? EXIT_CONFIG : 1)
})
