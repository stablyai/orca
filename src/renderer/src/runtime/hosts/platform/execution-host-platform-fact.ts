import type { ParsedExecutionHost } from '../../../../../shared/execution-host/execution-host'

/** Withhold unreported execution OS; quoting with client/endpoint guesses would target the wrong shell and must stop launch. */
export type ExecutionHostPlatformFact =
  | {
      kind: 'known'
      platform: NodeJS.Platform
      hostKind: ParsedExecutionHost['kind']
      /** A paired server's own Windows terminal shell, when it reported one. */
      terminalWindowsShell?: string | null
      /** Whether Git Bash is installed on a paired Windows server, when reported. */
      gitBashAvailable?: boolean
    }
  | {
      kind: 'withheld'
      reason: string
      recovery:
        | 'connectSsh'
        | 'sshUnavailable'
        | 'reconnectServer'
        | 'updateServer'
        | 'refreshProjects'
        /** A relayed WSL host its machine stopped idle: a person's Wake brings it back. */
        | 'wakeHost'
      pending?: boolean
      /** What to do, when this host says more than its recovery kind does (a relayed WSL host). */
      recoveryMessage?: string
      /** The host a person's Wake reaches, with recovery `wakeHost`. */
      wakeEnvironmentId?: string
    }
