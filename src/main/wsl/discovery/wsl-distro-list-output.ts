import { isUserWslDistro } from '#shared/wsl-move/wsl-bridge-distro-registration'

export function filterUserWslDistros(distros: string[]): string[] {
  return distros.filter(isUserWslDistro)
}

export function parseWslDistros(output: string): string[] {
  return output
    .replaceAll(String.fromCharCode(0), '')
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^\*\s*/, ''))
    .filter(Boolean)
}
