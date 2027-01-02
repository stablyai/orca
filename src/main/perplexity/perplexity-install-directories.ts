import { join } from 'node:path'

// install.sh's default folder; install.ps1 puts its own on PATH.
export function perplexityInstallDirectories(homePath: string): string[] {
  return process.platform === 'win32' ? [] : [join(homePath, '.local', 'bin')]
}
