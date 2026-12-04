import { createPublicKey } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { OrcaRuntimeService } from '../orca-runtime'
import { createHwRunStorage } from './hw-run-storage-client'
import { createHwRunLauncher } from './hw-run-launch'
import { startInheritedHwRunRuntimeSocket } from './hw-run-runtime-socket'

const REQUIRED = [
  'ORCA_HW_RUN_SOCKET_PATH',
  'ORCA_HW_RUN_PUBLIC_KEY',
  'ORCA_HW_RUN_POLICY_DB',
  'ORCA_HW_RUN_JOURNAL_DB',
  'ORCA_HW_RUN_ISSUER',
  'ORCA_HW_RUN_SUBJECT'
] as const

type Config = {
  socketPath: string
  fd: number
  publicKeyPath: string
  policyPath: string
  journalPath: string
  issuer: string
  subject: string
}

function readConfig(env: NodeJS.ProcessEnv): Config | undefined {
  if (!env.ORCA_HW_RUN_SOCKET_PATH) {
    return undefined
  }
  const missing = REQUIRED.filter((name) => !env[name])
  if (missing.length > 0) {
    throw new Error(`HW-run is configured but ${missing.join(', ')} is missing.`)
  }
  const fd = Number(env.ORCA_HW_RUN_SOCKET_FD ?? 3)
  // 0 is the listener when a service manager hands it over as stdin.
  if (!Number.isSafeInteger(fd) || fd < 0) {
    throw new Error('ORCA_HW_RUN_SOCKET_FD must name an inherited descriptor.')
  }
  return {
    socketPath: env.ORCA_HW_RUN_SOCKET_PATH!,
    fd,
    publicKeyPath: env.ORCA_HW_RUN_PUBLIC_KEY!,
    policyPath: env.ORCA_HW_RUN_POLICY_DB!,
    journalPath: env.ORCA_HW_RUN_JOURNAL_DB!,
    issuer: env.ORCA_HW_RUN_ISSUER!,
    subject: env.ORCA_HW_RUN_SUBJECT!
  }
}

export async function startConfiguredHwRunRuntime(
  runtime: OrcaRuntimeService,
  registerCleanup: (cleanup: () => Promise<void>) => void
) {
  let config: Config | undefined
  try {
    config = readConfig(process.env)
  } catch (error) {
    console.error('[hw-run] Signed HW-run socket did not start; HW-run jobs disabled.', error)
    return
  }
  if (!config) {
    return
  }
  let storage: ReturnType<typeof createHwRunStorage> | undefined
  try {
    const publicKey = createPublicKey(await readFile(config.publicKeyPath))
    const worker = createHwRunStorage(config)
    storage = worker
    await worker.open()
    const server = await startInheritedHwRunRuntimeSocket(
      {
        publicKey,
        policy: {
          allowedPrincipal: { issuer: config.issuer, subject: config.subject },
          nativeRepoIds: () => runtime.listRepos().map((repo) => repo.id),
          projectState: worker.projectState
        },
        journal: worker,
        runtime,
        launch: createHwRunLauncher(runtime)
      },
      { fd: config.fd, path: config.socketPath }
    )
    registerCleanup(async () => {
      try {
        await server.closeAndDrain()
      } finally {
        await worker.close()
      }
    })
    console.error('[hw-run] Signed HW-run socket is listening.')
  } catch (error) {
    await storage?.close().catch((closeError: unknown) => {
      console.error('[hw-run] Storage worker did not retire.', closeError)
    })
    console.error('[hw-run] Signed HW-run socket did not start; HW-run jobs disabled.', error)
  }
}
