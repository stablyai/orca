export const HOSTED_COMMAND_ENTRY = 'hosted-command-entry'
export const HOSTED_COMMAND_CLEANUP_MS = 5_000

export type HostedCommandOutput = { stdout: string | Uint8Array; stderr: string | Uint8Array }

export type HostedCommandRequest = {
  id: number
  command: string
  args: string[]
  cwd: string
  env: NodeJS.ProcessEnv
  encoding: BufferEncoding | 'buffer'
  maxBuffer: number
  stdin?: string
  timeout: number
}

export type HostedCommandMessage =
  | { type: 'run'; request: HostedCommandRequest }
  | { type: 'cancel'; id: number }

export type HostedCommandEvent =
  | { type: 'ready' }
  | { type: 'unavailable' }
  | { type: 'terminated'; id: number }
  | {
      type: 'result'
      id: number
      terminated?: true
      output: HostedCommandOutput
      error?: {
        message: string
        code?: string | number | null
        errno?: number
        path?: string
        syscall?: string
        signal?: NodeJS.Signals | null
        killed?: boolean
        cmd?: string
      }
      stopped?: 'abort' | 'timeout'
    }
