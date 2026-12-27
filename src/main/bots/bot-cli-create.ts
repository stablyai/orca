// `orca serve --allow-cli-bot-create`: a headless host whose operator lets this machine's own `orca`
// CLI create bots outright (`orca bot create` without --offer), so a host can be provisioned from a
// checkout with nobody pressing Create bot. Off unless serve was started with the flag or the
// desktop owner explicitly enabled Settings › Bots › Allow local CLI to create bots.
import { ORCA_SERVE_ALLOW_CLI_BOT_CREATE_ENV } from '../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'

let allowed = false

export function setCliBotCreateAllowed(value: boolean): void {
  allowed = value
}

export function isCliBotCreateAllowed(settings?: { allowCliBotCreate?: boolean } | null): boolean {
  return allowed || settings?.allowCliBotCreate === true
}

/** Read once and drop it, so nothing orcad starts inherits it. */
export function takeOrcadServeAllowCliBotCreate(env: NodeJS.ProcessEnv = process.env): boolean {
  const enabled = env[ORCA_SERVE_ALLOW_CLI_BOT_CREATE_ENV] === '1'
  delete env[ORCA_SERVE_ALLOW_CLI_BOT_CREATE_ENV]
  return enabled
}
