import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, rename, rm } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import { runProcess } from '@orca/process-host'

const versionPattern =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/

export function isReleaseVersion(value) {
  return typeof value === 'string' && versionPattern.test(value)
}

function isAbsolutePath(value) {
  return typeof value === 'string' && isAbsolute(value)
}

function isCommand(value) {
  return (
    isAbsolutePath(value?.program) &&
    Array.isArray(value.args) &&
    value.args.every((arg) => typeof arg === 'string')
  )
}

export function validateDeploymentConfig(config, version) {
  if (
    config?.version !== version ||
    !isAbsolutePath(config?.stateDirectory) ||
    !isAbsolutePath(config?.rehearsals) ||
    !isAbsolutePath(config?.desktop?.package) ||
    !isCommand(config.desktop.probe) ||
    !isCommand(config.desktop.install) ||
    !isCommand(config.server?.command) ||
    typeof config.server.target !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(config.server.target) ||
    ![config.desktop, config.server].every(
      ({ sha256 }) => typeof sha256 === 'string' && /^[a-f0-9]{64}$/.test(sha256)
    )
  ) {
    throw new Error(
      'Deployment config requires matching version, absolute paths, commands and SHA-256 pins'
    )
  }
}

async function run(command, args, label) {
  const result = await runProcess({
    program: command.program,
    args: [...command.args, ...args],
    timeoutMs: 15 * 60_000,
    maxOutputBytes: 64 * 1024,
    killOnOutputLimit: true,
    terminationBarrier: true
  })
  if (result.code !== 0 || result.timedOut || result.outputTruncated) {
    throw new Error(`${label} failed; inspect the adapter's log`)
  }
  return result.stdout
}

async function readResult(command, args, label) {
  const output = await run(command, args, label)
  try {
    return JSON.parse(output)
  } catch {
    throw new Error(`${label} did not report a JSON result`)
  }
}

export async function sha256File(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk)
  }
  return hash.digest('hex')
}

async function verifyPackage(path, expected) {
  if ((await sha256File(path)) !== expected) {
    throw new Error('Desktop package SHA-256 does not match the release pin')
  }
}

export function createDesktopAdapter(config, { id, version, directory }) {
  const pkg = join(directory, `desktop-${basename(config.package)}`)
  async function probe(expectedVersion) {
    const status = await readResult(config.probe, [], 'Desktop probe')
    if (
      !isReleaseVersion(status?.version) ||
      status.healthy !== true ||
      (expectedVersion !== undefined && status.version !== expectedVersion)
    ) {
      throw new Error('Desktop probe did not identify the expected healthy release')
    }
    return { currentVersion: status.version, sha256: config.sha256 }
  }
  async function inspect(expectedVersion) {
    await verifyPackage(pkg, config.sha256)
    return probe(expectedVersion)
  }
  return {
    async prepare() {
      const temporary = join(directory, `package-${randomUUID()}.tmp`)
      try {
        await copyFile(config.package, temporary)
        await verifyPackage(temporary, config.sha256)
        await rename(temporary, pkg)
      } finally {
        await rm(temporary, { force: true })
      }
      return inspect()
    },
    revalidate: () => inspect(),
    async cutover(currentVersion) {
      await inspect(currentVersion)
      await run(
        config.install,
        [pkg, version, config.sha256, currentVersion, id],
        'Desktop install'
      )
      await probe(version)
    }
  }
}

export function createServerAdapter(config, { id, version }) {
  const invoke = async (operation, ...extra) => {
    const receipt = await readResult(
      config.command,
      [operation, config.target, id, version, config.sha256, ...extra],
      `Server ${operation}`
    )
    if (
      receipt?.target !== config.target ||
      receipt.deploymentId !== id ||
      receipt.version !== version ||
      receipt.sha256 !== config.sha256
    ) {
      throw new Error(
        `Server ${operation} did not verify the expected target, deployment and artifact`
      )
    }
    return receipt
  }
  const inspect = async (operation) => {
    const receipt = await invoke(operation)
    if (!isReleaseVersion(receipt.currentVersion) || receipt.staged !== true) {
      throw new Error(`Server ${operation} did not verify the staged release and current version`)
    }
    return { currentVersion: receipt.currentVersion, sha256: config.sha256 }
  }
  return {
    prepare: () => inspect('prepare'),
    revalidate: () => inspect('revalidate'),
    async cutover(currentVersion) {
      const switched = await invoke('fenced-cutover', currentVersion)
      if (
        switched.activeVersion !== version ||
        switched.workComplete !== true ||
        switched.oldServiceExited !== true ||
        switched.restartBlockHeldThroughVerification !== true ||
        switched.healthy !== true
      ) {
        throw new Error('Server did not prove a completed, fenced cutover')
      }
      const verified = await invoke('verify')
      if (verified.activeVersion !== version || verified.healthy !== true) {
        throw new Error(`Server is not healthy on ${version}`)
      }
    }
  }
}
