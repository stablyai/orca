import type { AntigravityAccountState } from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'

export async function resolveDefaultWslSelectDistro(
  list: Promise<AntigravityAccountState>
): Promise<string> {
  const distro = (await list).resolvedWslDistro?.trim()
  if (!distro) {
    throw new Error('Orca could not determine the default WSL distro for Antigravity accounts.')
  }
  return distro
}
