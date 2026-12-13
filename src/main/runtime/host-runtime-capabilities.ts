import { readDesktopCoreOwner } from '../../shared/backend/desktop-core-owner-switch'

export const AGENT_CLI_AUTO_UPDATE_CAPABILITY = 'agent-cli-auto-update.v1'
export function supportsAgentCliAutoUpdate(platform = process.platform): boolean {
  return (platform === 'darwin' || platform === 'linux') && readDesktopCoreOwner() === 'main'
}
