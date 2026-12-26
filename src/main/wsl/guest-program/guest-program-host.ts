import type { Readable, Writable } from 'node:stream'

/** A command running on the host, with its stdio on this side. */
export type GuestHelpersChild = {
  stdin: Writable
  stdout: Readable
  stderr: Readable
  on(event: 'close', listener: (code: number | null) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  kill(): unknown
}

export type GuestHelpersHost = {
  /** Unique per host, for what this app start remembers about it. */
  key: string
  kind: 'wsl'
  /** The program's folder, relative to the host's $HOME. */
  homeDir: string
  /** Runs `sh -c <command>`. */
  run(command: string): Promise<GuestHelpersChild>
  /** False while a command here would start a distro that the user stopped. */
  mayRun(): Promise<boolean>
}
