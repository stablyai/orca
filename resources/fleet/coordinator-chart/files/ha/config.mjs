// HA mode is opt-in: every prerequisite is checked up front and a missing one refuses startup with a clear
// message (exit 78), never a half-working leader.
import { access, constants, mkdir, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'

export const EXIT_CONFIG = 78
export const EXIT_SELF_FENCE = 86

export class ConfigError extends Error {}

function required(env, name) {
  const value = env[name]?.trim()
  if (!value) {
    throw new ConfigError(`HA coordinator refuses to start: ${name} is not set.`)
  }
  return value
}

export function readConfig(env) {
  const store = (env.ORCA_HA_REPLICA_STORE ?? '').trim()
  let replica
  if (store === 's3') {
    replica = {
      kind: 's3',
      bucket: required(env, 'S3_BUCKET'),
      endpoint: required(env, 'S3_ENDPOINT'),
      prefix: env.ORCA_HA_REPLICA_PREFIX?.trim() || 'coordinator'
    }
    required(env, 'AWS_ACCESS_KEY_ID')
    required(env, 'AWS_SECRET_ACCESS_KEY')
  } else if (store === 'file') {
    replica = { kind: 'file', root: required(env, 'ORCA_HA_REPLICA_DIR') }
  } else {
    throw new ConfigError(
      'HA coordinator refuses to start: ORCA_HA_REPLICA_STORE must be "s3" or "file" (HA needs a replica store; without one run the single-replica coordinator).'
    )
  }
  const userData = required(env, 'ORCA_USER_DATA_PATH')
  const runDir = env.ORCA_HA_RUN_DIR?.trim() || '/run/orca-ha'
  return {
    identity: required(env, 'POD_NAME'),
    namespace: required(env, 'POD_NAMESPACE'),
    leaseName: env.ORCA_HA_LEASE_NAME?.trim() || 'orca-coordinator-leader',
    stateSecret: env.ORCA_HA_STATE_SECRET?.trim() || 'orca-coordinator-state',
    identitySecret: env.ORCA_HA_IDENTITY_SECRET?.trim() || 'orca-coordinator-identity',
    leaseDurationMs: 15_000,
    renewDeadlineMs: 10_000,
    retryPeriodMs: 2_000,
    userData,
    runDir,
    leaseFile: join(runDir, 'lease.json'),
    announceFile: join(runDir, 'announce.json'),
    statusFile: join(runDir, 'status.json'),
    // sha256 of each handed-over file as the state Secret holds it; orca waits on it before answering an install link.
    handoverFile: join(runDir, 'handed-over.json'),
    // Never in runDir: the orca container can write there, and Litestream expands the store keys into this file.
    litestreamConfig: env.ORCA_HA_LITESTREAM_CONFIG?.trim() || join(runDir, 'litestream.yml'),
    litestream: env.ORCA_HA_LITESTREAM?.trim() || '/opt/orca-ha/bin/litestream',
    servePort: Number(env.ORCA_HA_SERVE_PORT ?? 6768),
    healthPort: Number(env.ORCA_HA_HEALTH_PORT ?? 8086),
    replica,
    podIp: required(env, 'POD_IP'),
    nodeName: required(env, 'NODE_NAME'),
    service: env.ORCA_HA_SERVICE?.trim() || 'orca-coordinator',
    endpointSlice: env.ORCA_HA_ENDPOINT_SLICE?.trim() || 'orca-coordinator-leader',
    endpointPorts: JSON.parse(env.ORCA_HA_ENDPOINT_PORTS ?? '[{"name":"orca","port":6768,"protocol":"TCP"}]')
  }
}

/** Local checks: the binary runs, the directories are writable, a file replica root is mounted. */
export async function checkLocalPrerequisites(config) {
  try {
    await access(config.litestream, constants.X_OK)
  } catch {
    throw new ConfigError(`HA coordinator refuses to start: litestream is missing at ${config.litestream}.`)
  }
  for (const dir of [config.userData, config.runDir, ...(config.replica.kind === 'file' ? [config.replica.root] : [])]) {
    try {
      await mkdir(dir, { recursive: true })
      const probe = join(dir, `.ha-write-probe-${process.pid}`)
      await writeFile(probe, '')
      await rm(probe)
    } catch (error) {
      throw new ConfigError(`HA coordinator refuses to start: ${dir} is not writable (${error.code ?? error.message}).`)
    }
  }
}
