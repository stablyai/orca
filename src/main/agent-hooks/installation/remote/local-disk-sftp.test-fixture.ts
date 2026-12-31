import * as fs from 'node:fs'
import { join } from 'node:path'
import type { SFTPWrapper } from 'ssh2'

type NodeCallback = (error: NodeJS.ErrnoException | null, value?: unknown) => void

// Serve SFTP from local disk; ssh2 reports a missing file as status code 2 and link conflicts as 4.
export function localDiskSftp(options?: {
  onBeforeWrite?: (path: string) => void
  onBeforePublish?: (src: string, dst: string) => void
  failWriteForPath?: (path: string) => Error | null
  failHardlinkError?: Error
  uidForPath?: (path: string) => number
  /** What a relative path resolves against, as on a real server. */
  home?: string
}): SFTPWrapper {
  const methods = [
    'readFile',
    'readdir',
    'writeFile',
    'stat',
    'lstat',
    'realpath',
    'rename',
    'unlink',
    'chmod',
    'mkdir'
  ] as const
  const forward =
    (name: (typeof methods)[number] | 'ext_openssh_hardlink', call: (...args: unknown[]) => void) =>
    (...args: unknown[]): void => {
      if (options?.home && args[0] === '.') {
        args[0] = options.home
      }
      if (name === 'writeFile' && typeof args[0] === 'string') {
        options?.onBeforeWrite?.(args[0])
        const failure = options?.failWriteForPath?.(args[0])
        if (failure) {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ssh2 and node:fs both pass the callback last.
          const callback = args.pop() as NodeCallback
          callback(failure)
          return
        }
      }
      if (name === 'ext_openssh_hardlink' && options?.failHardlinkError) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ssh2 and node:fs both pass the callback last.
        const callback = args.pop() as NodeCallback
        callback(options.failHardlinkError)
        return
      }
      if (
        (name === 'rename' || name === 'ext_openssh_hardlink') &&
        typeof args[0] === 'string' &&
        typeof args[1] === 'string'
      ) {
        options?.onBeforePublish?.(args[0], args[1])
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ssh2 and node:fs both pass the callback last.
      const callback = args.pop() as NodeCallback
      call(...args, (error: NodeJS.ErrnoException | null, value?: unknown) => {
        if (options?.uidForPath && value instanceof fs.Stats && typeof args[0] === 'string') {
          value.uid = options.uidForPath(args[0])
        }
        const directory = args[0]
        const entries =
          name === 'readdir' && Array.isArray(value) && typeof directory === 'string'
            ? value.map((filename: string) => ({
                filename,
                attrs: fs.lstatSync(join(directory, filename))
              }))
            : value
        callback(
          error?.code === 'ENOENT'
            ? Object.assign(error, { code: 2 })
            : error?.code === 'EEXIST'
              ? Object.assign(error, { code: 4 })
              : error,
          entries
        )
      })
    }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the installer only calls these callback methods.
  return Object.fromEntries([
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each node:fs method here takes its callback last, like ssh2's.
    ...methods.map((name) => [name, forward(name, fs[name] as (...args: unknown[]) => void)]),
    [
      'ext_openssh_hardlink',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fs.link takes (src, dst, callback), matching ext_openssh_hardlink.
      forward('ext_openssh_hardlink', fs.link as (...args: unknown[]) => void)
    ]
  ]) as unknown as SFTPWrapper
}
