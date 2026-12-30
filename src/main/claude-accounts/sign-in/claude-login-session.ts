import { CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE } from '#shared/agent-accounts/claude/claude-sign-in-link'
import { HostCopyError } from '#shared/host-copy/host-copy-error'
import { runAsWslUserAct } from '../../wsl/discovery/wsl-user-act-scope'
import type { ClaudeCommandConfig, ClaudeCommandOptions } from './claude-command-process'
import { parseClaudePastedCodeSignInLink } from './claude-pasted-code-login'
import { prepareClaudeSignInBrowser, type ClaudeSignInBrowser } from './claude-sign-in-browser'

// Allow time to copy the link into a private window and sign in.
const LOGIN_TIMEOUT_MS = 600_000
const MAX_SCAN_CHARS = 8_000

type ClaudeLoginSessionDependencies = {
  runCommand: (
    args: string[],
    config: ClaudeCommandConfig,
    timeoutMs: number,
    options?: ClaudeCommandOptions
  ) => Promise<string>
  setCancel: (cancel: (() => boolean) | null) => void
  openWslSignInLink?: ((signInLink: string) => void) | null
}

export type ClaudeLoginPastedCodeHooks = {
  onLink: (signInLink: string) => void
  /** The login goes on with only the pasted-code link. */
  onBrowserLinkMissing: () => void
  setSubmit: (submit: ((code: string) => void) | null) => void
}

/** With `onLink`, suppress browser opening and fail if no link arrives. */
export async function runClaudeLoginSession(
  folder: ClaudeCommandConfig,
  dependencies: ClaudeLoginSessionDependencies,
  onLink?: (signInLink: string) => void,
  pastedCode?: ClaudeLoginPastedCodeHooks
): Promise<void> {
  const controller = new AbortController()
  const watch = new AbortController()
  let linkMissing = false
  let scanned = ''
  let codeLinkPublished = false
  let sendToClaude: ((text: string) => void) | null = null
  let codeSent = false
  dependencies.setCancel(() => {
    if (controller.signal.aborted) {
      return false
    }
    controller.abort()
    return true
  })
  try {
    // Stock WSL distros may lack a browser opener.
    const openLink =
      !onLink && folder.linuxPath !== null && folder.wslDistro !== null
        ? (dependencies.openWslSignInLink ?? undefined)
        : undefined
    // Copy-link setup must fail closed to respect the request to avoid opening a browser.
    const browser = onLink
      ? await prepareClaudeSignInBrowser(folder)
      : openLink
        ? await prepareOpenerBrowser(folder)
        : null
    const deliverLink = onLink ?? openLink
    // Suppress late links after cancellation or login completion.
    const stopped = AbortSignal.any([watch.signal, controller.signal])
    // Auto-open waits through slow distro startup without ending the login.
    const waitMs = onLink ? undefined : LOGIN_TIMEOUT_MS
    void browser?.nextLink(stopped, waitMs).then((signInLink) => {
      if (stopped.aborted) {
        return
      }
      if (signInLink) {
        deliverLink?.(signInLink)
        return
      }
      if (onLink) {
        if (codeLinkPublished) {
          pastedCode?.onBrowserLinkMissing()
          return
        }
        linkMissing = true
        controller.abort()
      } else {
        // Keep login cancellable; Copy link remains available as a fallback.
        console.warn('[claude-accounts] Claude handed over no WSL sign-in link to open.')
      }
    })
    pastedCode?.setSubmit((code) => {
      if (!sendToClaude || !codeLinkPublished || controller.signal.aborted) {
        throw new Error(CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE)
      }
      if (codeSent) {
        return
      }
      codeSent = true
      sendToClaude(`${code.trim()}\n`)
    })
    try {
      // Sign-in is a user act: its wsl.exe starts the distro, which background holds must hear.
      await runAsWslUserAct(folder.wslDistro, () =>
        dependencies.runCommand(['auth', 'login', '--claudeai'], folder, LOGIN_TIMEOUT_MS, {
          signal: controller.signal,
          keepStdinOpen: true,
          browser: browser?.path,
          onStdin: pastedCode
            ? (send) => {
                sendToClaude = send
              }
            : undefined,
          onStdout: pastedCode
            ? (text) => {
                if (codeLinkPublished) {
                  return
                }
                scanned = `${scanned}${text}`.slice(-MAX_SCAN_CHARS)
                const url = parseClaudePastedCodeSignInLink(scanned)
                if (!url) {
                  return
                }
                codeLinkPublished = true
                pastedCode.onLink(url)
              }
            : undefined
        })
      )
    } catch (error) {
      if (linkMissing) {
        throw new HostCopyError('claudeSignInFailed')
      }
      const exited = error instanceof Error && /^Claude command (failed|exited)/.test(error.message)
      if (codeSent && exited && !controller.signal.aborted) {
        throw new HostCopyError('claudePastedCodeRejected', undefined, { cause: error })
      }
      throw error
    } finally {
      watch.abort()
      pastedCode?.setSubmit(null)
      await browser?.dispose().catch((error: unknown) => {
        console.warn('[claude-accounts] Could not remove the Claude sign-in browser:', error)
      })
    }
  } finally {
    dependencies.setCancel(null)
  }
}

// Browser-opener setup is optional for ordinary login.
async function prepareOpenerBrowser(
  folder: ClaudeCommandConfig
): Promise<ClaudeSignInBrowser | null> {
  try {
    return await prepareClaudeSignInBrowser(folder)
  } catch {
    return null
  }
}
