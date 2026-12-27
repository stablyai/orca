import { runProcess } from '@orca/process-host'

/** macOS: applies a `chflags` flag list such as `nohidden`; false when it could not. */
export async function changeMacosFileFlags(path: string, flags: string): Promise<boolean> {
  try {
    const result = await runProcess({
      program: '/usr/bin/chflags',
      args: [flags, path],
      maxOutputBytes: 8192
    })
    return result.code === 0
  } catch {
    return false
  }
}
