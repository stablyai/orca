import { windowsProcessTreeAddon } from './windows-process-table'

export type WindowsJobFailure = {
  reason: string
  win32Error?: number
} & ({ kind: 'not_started' } | { kind: 'unknown' })

export type WindowsPipedJob = {
  kind: 'opened'
  resume: () => WindowsJobFailure | undefined
  stop: () => WindowsJobFailure | undefined
  close: () => void
  poll: (input?: Buffer) =>
    | WindowsJobFailure
    | {
        kind: 'state'
        code?: number
        empty: boolean
        drained: boolean
        stdout?: Buffer
        stderr?: Buffer
        written: number
        inputClosed: boolean
      }
}

export type OpenWindowsPipedJob = (
  file: string,
  commandLine: string,
  cwd: string,
  environment: string[],
  path: string,
  exactApplication: boolean
) => WindowsPipedJob | WindowsJobFailure

export function loadWindowsPipedJob(): OpenWindowsPipedJob | undefined {
  const open = windowsProcessTreeAddon()?.openPipedJobV2
  return typeof open === 'function' ? open : undefined
}
