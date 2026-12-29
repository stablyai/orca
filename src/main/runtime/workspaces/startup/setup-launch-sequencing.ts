import { randomUUID } from 'node:crypto'
import type { WorktreeSetupLaunch } from '#shared/worktree/creation/launch-types'

type Ports = {
  autoCloses?: () => boolean
  expectSetupAutoClose?: (worktreeId: string, token: string) => void
}

/** This host's own setting decides, so every command and watcher of the Setup shares one token. */
export function withAutoCloseToken<S extends WorktreeSetupLaunch | undefined>(
  setup: S,
  ports: Ports
): S {
  return setup && ports.autoCloses?.() ? { ...setup, setupCompletionToken: randomUUID() } : setup
}

/** A Setup handed to the window to start: main must find its PTY by the token it prints. */
export function expectAutoCloseSetup(
  ports: Ports,
  worktreeId: string,
  setup: WorktreeSetupLaunch | undefined
): void {
  if (setup?.setupCompletionToken) {
    ports.expectSetupAutoClose?.(worktreeId, setup.setupCompletionToken)
  }
}

/** A Setup handed to the window to start: this host's setting mints (or keeps) the token and expects its marker. */
export function attachExpectedSetupAutoCloseToken<S extends WorktreeSetupLaunch | undefined>(
  runtime: {
    isSetupTabAutoCloseEnabled: () => boolean
    expectSetupTabAutoClose: (worktreeId: string, token: string) => void
  },
  worktreeId: string,
  setup: S
): S {
  // A command built before the setting went on prints no token, so none is expected.
  const printsNoToken = setup?.command && !setup.setupCompletionToken
  if (!setup || printsNoToken || !runtime.isSetupTabAutoCloseEnabled()) {
    return setup
  }
  const setupCompletionToken = setup.setupCompletionToken ?? randomUUID()
  runtime.expectSetupTabAutoClose(worktreeId, setupCompletionToken)
  return { ...setup, setupCompletionToken }
}
