/// <reference types="vite/client" />

import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { OnboardingFeatureSetupDeps } from '@/components/onboarding/onboarding-feature-setup-deps'
import type { MonacoE2EProbe } from './components/editor/monaco/monaco-e2e-probe'
import type { TerminalWorktreeParkingDebugVerdict } from './components/terminal-pane/parking/instrumentation/terminal-parking-debug-verdict'
import type { TerminalPtyPreSpawnE2EBarrier } from './components/terminal-pane/pty-transport/ipc/terminal-pty-pre-spawn-e2e-barrier'

declare global {
  /** Full commit the build was made from, stamped by the renderer build. */
  const ORCA_BUILD_COMMIT: string
  var MonacoEnvironment:
    | {
        getWorker(workerId: string, label: string): Worker
      }
    | undefined
  /** Set by a Monaco locale pack; Monaco reads it on every string lookup. */
  var _VSCODE_NLS_MESSAGES: (string | null)[] | undefined
  var _VSCODE_NLS_LANGUAGE: string | undefined
  // oxlint-disable-next-line typescript-eslint/consistent-type-definitions -- declaration merging requires interface
  interface Window {
    __paneManagers?: Map<string, PaneManager>
    __onboardingFeatureSetupDeps?: OnboardingFeatureSetupDeps
    __terminalParkingDebug?: {
      parkDelayMs: number
      parkedTabIds: () => string[]
      /** A tab's scrollback across both store homes, via the one resolver production reads through. */
      resolveLeafScrollback: (tabId: string) => Record<string, string> | undefined
      retentionLimit: number | null
      worktreeVerdicts: () => TerminalWorktreeParkingDebugVerdict[]
    }
    __monacoEditorE2E?: MonacoE2EProbe
    __e2ePtyAppliedSizeReadDelayMs?: number
    __terminalPtyPreSpawnE2EBarrier?: TerminalPtyPreSpawnE2EBarrier
    /** E2E builds only: whether a paired server's layout frames, not the mirror, draw the workspace. */
    __isFrameDrawnServerWorkspaceE2E?: (environmentId: string, worktreeId: string) => boolean
    /** E2E/test builds only: layout cache oracle errors recorded in this window. */
    __orcaLayoutCacheOracleErrors?: string[]
    /** Chromium Local Font Access; not yet in TypeScript's DOM lib. */
    queryLocalFonts?: () => Promise<{ family: string }[]>
  }
}

// oxlint-disable-next-line typescript-eslint/consistent-type-definitions -- declaration merging requires interface
interface ImportMetaEnv {
  readonly VITE_DIRECT_SSH_RECONNECT_COORDINATOR?: string
  readonly VITE_EXPOSE_STORE?: boolean
  readonly VITE_SKILL_WARNING_PREVIEW?: string
}

export {}
