// Private build only: hands an orca:// link to the Orca app through the OS's handler for the scheme.
import { spawn } from 'node:child_process'

/** Hands an orca:// link to the OS's handler for the scheme (the Orca app). No shell: the link has `&`. */
export function openUrlWithOs(url: string): void {
  const [command, args] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
        : ['xdg-open', [url]]
  const child = spawn(command, args, { detached: true, stdio: 'ignore' })
  child.once('error', () => {})
  child.unref()
}
