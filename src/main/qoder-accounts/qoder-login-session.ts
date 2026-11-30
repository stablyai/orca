import { spawnProcess } from '@orca/process-host'
import { QODER_LOGIN_CANCELLED_MESSAGE } from '../../shared/agent-accounts/qoder/qoder-auth-errors'
import { getSpawnArgsForWindows } from '../../shared/shell/launch/windows-batch-spawn'
import { stripAnsiEscapeSequences } from '../../shared/terminal/protocol/escape/ansi-escape-sequences'
import { resolveHiddenProbeCwd } from '../lib/hidden-probe-cwd'
import {
  buildQoderConfigEnv,
  resolveQoderCli
} from '../rate-limits/providers/qoder/qoder-cli-command'

const LOGIN_TIMEOUT_MS = 300_000
const MAX_OUTPUT_CHARS = 8_000

export function extractQoderLoginUrl(output: string): string | null {
  const clean = stripAnsiEscapeSequences(output)
  const match = clean.match(/https:\/\/[^\s"'<>]+/i)
  if (!match) {
    return null
  }
  return match[0].replace(/[),.;]+$/, '')
}

export type QoderLoginSessionDependencies = {
  setCancel: (cancel: () => boolean) => void
  onAuthUrl: (url: string) => void
}

export async function runQoderLoginSession(
  managedConfigDir: string,
  dependencies: QoderLoginSessionDependencies
): Promise<void> {
  let cancelled = false
  let killChild: (() => void) | null = null

  dependencies.setCancel(() => {
    if (cancelled) {
      return false
    }
    cancelled = true
    killChild?.()
    return true
  })

  const cli = await resolveQoderCli()
  if (cancelled) {
    throw new Error(QODER_LOGIN_CANCELLED_MESSAGE)
  }
  if (!cli) {
    throw new Error('Qoder CLI (`qodercli`) was not found on this machine.')
  }

  const env = buildQoderConfigEnv(cli.env, managedConfigDir)
  const { spawnCmd, spawnArgs } = getSpawnArgsForWindows(cli.program, ['login'])

  await new Promise<void>((resolvePromise, rejectPromise) => {
    let settled = false
    let output = ''
    let emittedUrl: string | null = null

    const spawned = spawnProcess({
      program: spawnCmd,
      args: spawnArgs,
      cwd: resolveHiddenProbeCwd(),
      env
    })
    killChild = () => {
      try {
        spawned.kill()
      } catch {
        // Process already exited.
      }
    }

    const timer = setTimeout(() => {
      killChild?.()
      finish(new Error('Qoder login timed out. Please try again.'))
    }, LOGIN_TIMEOUT_MS)

    const finish = (error: Error | null): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      killChild = null
      if (error) {
        rejectPromise(error)
      } else {
        resolvePromise()
      }
    }

    const handleChunk = (chunk: Buffer): void => {
      output += chunk.toString('utf8')
      if (output.length > MAX_OUTPUT_CHARS) {
        output = output.slice(-MAX_OUTPUT_CHARS)
      }
      if (!emittedUrl) {
        const url = extractQoderLoginUrl(output)
        if (url) {
          emittedUrl = url
          dependencies.onAuthUrl(url)
        }
      }
    }

    spawned.stdout?.on('data', handleChunk)
    spawned.stderr?.on('data', handleChunk)

    spawned.on('error', (error) => {
      finish(cancelled ? new Error(QODER_LOGIN_CANCELLED_MESSAGE) : error)
    })

    spawned.on('close', (code) => {
      if (cancelled) {
        finish(new Error(QODER_LOGIN_CANCELLED_MESSAGE))
        return
      }
      if (code === 0) {
        finish(null)
        return
      }
      const summary = stripAnsiEscapeSequences(output).trim().split('\n').pop()?.trim()
      finish(
        new Error(
          summary
            ? `Qoder login failed: ${summary}`
            : `Qoder login exited with code ${code ?? 'unknown'}.`
        )
      )
    })
  })
}
