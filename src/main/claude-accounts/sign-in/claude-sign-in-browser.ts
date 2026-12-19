import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  CLAUDE_SIGN_IN_FAILED_MESSAGE,
  canCopyClaudeSignInLink
} from '../../../shared/agent-accounts/claude/claude-sign-in-link'
import type { ClaudeCommandConfig } from './claude-command-process'

const HELPER_NAME = '.orca-sign-in-browser'
const LINK_SUFFIX = '.link'
const POLL_INTERVAL_MS = 250
const LINK_WAIT_MS = 60_000
// Claude discards BROWSER stdout; its printed link uses a different pasted-code flow.
const HELPER_SCRIPT = `#!/bin/sh\nprintf '%s' "$1" > "$0.tmp" && mv "$0.tmp" "$0${LINK_SUFFIX}"\n`
const CLAUDE_AUTHORIZE_HOSTS = new Set(['claude.com', 'claude.ai'])
const LOCAL_CALLBACK_HOSTS = new Set(['localhost', '127.0.0.1'])

export type ClaudeSignInBrowser = {
  /** BROWSER as the Claude process sees it. */
  path: string
  /** Null on cancellation, timeout, or an invalid callback link. */
  nextLink: (signal: AbortSignal, waitMs?: number) => Promise<string | null>
  dispose: () => Promise<void>
}

export function isClaudeLocalSignInLink(signInLink: string): boolean {
  try {
    const url = new URL(signInLink)
    const redirect = new URL(url.searchParams.get('redirect_uri') ?? '')
    return (
      url.protocol === 'https:' &&
      CLAUDE_AUTHORIZE_HOSTS.has(url.hostname) &&
      redirect.protocol === 'http:' &&
      LOCAL_CALLBACK_HOSTS.has(redirect.hostname)
    )
  } catch {
    return false
  }
}

/** Capture BROWSER links without opening a browser. */
export async function prepareClaudeSignInBrowser(
  folder: ClaudeCommandConfig
): Promise<ClaudeSignInBrowser> {
  const isWsl = folder.linuxPath !== null && folder.wslDistro !== null
  if (!canCopyClaudeSignInLink(process.platform === 'win32', isWsl ? 'wsl' : 'host')) {
    throw new Error(CLAUDE_SIGN_IN_FAILED_MESSAGE)
  }
  // Host System default uses a private temp directory so we never write helpers into ~/.claude
  // or fail on unexpanded ~/... CLAUDE_CONFIG_DIR overrides.
  const useTempDir = !isWsl && folder.envConfigDir !== undefined
  let tempDir: string | null = null
  let helperPath = join(folder.windowsPath, HELPER_NAME)
  let linkPath = `${helperPath}${LINK_SUFFIX}`
  const dispose = async (): Promise<void> => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true })
      return
    }
    await Promise.all(
      [helperPath, linkPath, `${helperPath}.tmp`].map((path) => rm(path, { force: true }))
    )
  }
  try {
    if (useTempDir) {
      tempDir = await mkdtemp(join(tmpdir(), 'orca-claude-sign-in-'))
      helperPath = join(tempDir, HELPER_NAME)
      linkPath = `${helperPath}${LINK_SUFFIX}`
    } else {
      await dispose()
    }
    await writeFile(helperPath, HELPER_SCRIPT, { mode: 0o700 })
  } catch (error) {
    console.warn('[claude-accounts] Could not prepare the Claude sign-in browser:', error)
    await dispose().catch(() => {})
    throw new Error(CLAUDE_SIGN_IN_FAILED_MESSAGE)
  }
  return {
    path: isWsl && folder.linuxPath ? posix.join(folder.linuxPath, HELPER_NAME) : helperPath,
    nextLink: (signal, waitMs = LINK_WAIT_MS) => pollForLink(linkPath, signal, waitMs),
    dispose
  }
}

async function pollForLink(
  linkPath: string,
  signal: AbortSignal,
  waitMs: number
): Promise<string | null> {
  const deadline = Date.now() + waitMs
  while (!signal.aborted && Date.now() < deadline) {
    const signInLink = await readFile(linkPath, 'utf8').then(
      (text) => text.trim(),
      () => null
    )
    if (signInLink !== null) {
      if (isClaudeLocalSignInLink(signInLink)) {
        return signInLink
      }
      console.warn('[claude-accounts] Claude handed BROWSER an unexpected sign-in link.')
      return null
    }
    await delay(POLL_INTERVAL_MS, undefined, { signal }).catch(() => {})
  }
  return null
}
