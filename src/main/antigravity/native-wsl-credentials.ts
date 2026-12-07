import { createHash } from 'node:crypto'
import { decodeWslBase64Payload } from '../codex-accounts/runtime-home/wsl/wsl-codex-auth-batch-reader'
import { readWslDistroRunningState } from '../wsl/discovery/wsl-background-distro-gate'
import { runWslProcess, type WslSpec } from '../wsl/execution/wsl-runner'
import { parseAntigravityNativeCredential } from './native-credential-codec'
import { ANTIGRAVITY_CREDENTIAL_CONFLICT, markPublishedError } from './native-file-credential-stage'
import {
  WSL_CREDENTIAL_CONFLICT_EXIT,
  WSL_CREDENTIAL_PUBLISHED_CONFLICT_EXIT,
  WSL_CREDENTIAL_READ_SCRIPT,
  WSL_CREDENTIAL_UNPUBLISHED_EXIT,
  WSL_CREDENTIAL_WRITE_SCRIPT
} from './native-wsl-credential-scripts'
import type { AntigravityCredentialBackend } from './native-account-service'

type WslCredentialDeps = {
  runningState: (distro: string) => Promise<'running' | 'stopped' | 'unverifiable'>
  run: (spec: WslSpec) => Promise<{ code: number | null; stdout: string; timedOut: boolean }>
}

const defaultDeps: WslCredentialDeps = {
  runningState: (distro) => readWslDistroRunningState(distro),
  run: runWslProcess
}

/** agy's credential file inside one WSL distro; never starts the distro to read or write it. */
export function createAntigravityWslCredentialBackend(
  distro: string,
  deps: WslCredentialDeps = defaultDeps
): AntigravityCredentialBackend {
  const label = `WSL (${distro})`
  async function guest(
    spec: Pick<WslSpec, 'args' | 'input' | 'maxOutputBytes' | 'signal'> & { script: string }
  ) {
    if (spec.signal?.aborted) {
      throw spec.signal.reason ?? new Error('Aborted')
    }
    const state = await deps.runningState(distro)
    if (spec.signal?.aborted) {
      throw spec.signal.reason ?? new Error('Aborted')
    }
    if (state !== 'running') {
      throw new Error(
        state === 'stopped'
          ? `${label} is not running. Start it, then refresh Antigravity accounts.`
          : `Orca could not confirm that ${label} is running. Refresh Antigravity accounts to try again.`
      )
    }
    return deps.run({ ...spec, distro, loginPath: 'none', timeoutMs: 10_000 })
  }

  async function read(signal?: AbortSignal) {
    const result = await guest({
      script: WSL_CREDENTIAL_READ_SCRIPT,
      maxOutputBytes: 128 * 1024,
      signal
    })
    const row = result.stdout.trim()
    if (result.code === 0 && !result.timedOut && row === 'missing') {
      return null
    }
    const contents =
      result.code === 0 && !result.timedOut && row.startsWith('present:')
        ? decodeWslBase64Payload(row.slice('present:'.length))
        : null
    if (contents === null) {
      throw new Error(`The Antigravity credential file in ${label} could not be read safely.`)
    }
    return parseAntigravityNativeCredential(contents)
  }

  return {
    read,
    async write(contents, expected) {
      parseAntigravityNativeCredential(contents)
      const expectedHash =
        expected === null ? '-' : createHash('sha256').update(expected, 'utf8').digest('hex')
      const nextHash = createHash('sha256').update(contents, 'utf8').digest('hex')
      const result = await guest({
        script: WSL_CREDENTIAL_WRITE_SCRIPT,
        args: [expectedHash, nextHash],
        input: contents
      })
      if (!result.timedOut && result.code === WSL_CREDENTIAL_CONFLICT_EXIT) {
        throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
      }
      if (!result.timedOut && result.code === WSL_CREDENTIAL_PUBLISHED_CONFLICT_EXIT) {
        throw markPublishedError(new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT))
      }
      if (!result.timedOut && result.code === WSL_CREDENTIAL_UNPUBLISHED_EXIT) {
        throw new Error(`Antigravity could not update its credential file in ${label}.`)
      }
      if (result.code !== 0 || result.timedOut) {
        const error = new Error(`Antigravity could not update its credential file in ${label}.`)
        const maybePublished =
          result.timedOut ||
          result.code === null ||
          result.stdout.split(/\r?\n/).includes('publishing')
        throw maybePublished ? markPublishedError(error) : error
      }
      try {
        if ((await read())?.contents !== contents) {
          throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
        }
      } catch (error) {
        throw markPublishedError(error)
      }
    }
  }
}
