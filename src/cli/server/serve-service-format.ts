import { serveGaveUpAdvice } from '../runtime/serve/supervision/serve-supervisor-brake'
import type { ServeServiceStatus } from './serve-service'
import { cliCommand } from '../../shared/cli/invoked-cli-command'

export function formatServeServiceInstall(result: Record<string, unknown>): string {
  if (result.dryRun) {
    return `Would write ${String(result.unitPath)}:\n\n${String(result.content)}`
  }
  const lines = [
    `Installed ${String(result.name)} (${String(result.manager)}) at ${String(result.unitPath)}.`
  ]
  if (result.logPath) {
    lines.push(`Log: ${String(result.logPath)}`)
  }
  if (result.linger === 'no') {
    lines.push(
      'Note: lingering is off for this user, so the service stops when you log out. Run `loginctl enable-linger` to keep it running.'
    )
  }
  lines.push(
    `Pairing is off in the service; pair clients with \`${cliCommand('serve')}\` in a terminal or from the desktop app.`
  )
  return lines.join('\n')
}

export function formatServeServiceStatus(status: ServeServiceStatus): string {
  if (!status.installed && status.verdict !== 'live') {
    return `${status.name} is not installed. Run \`${cliCommand('serve service install')}\`.`
  }
  const lines = [
    `${status.name} (${status.manager}): ${status.verdict}${status.pid ? `, pid ${status.pid}` : ''} — ${status.detail}`,
    `Unit: ${status.unitPath}${status.installed ? '' : ' (missing)'}`
  ]
  if (status.gaveUp) {
    lines.push(`Gave up: ${status.gaveUp} ${serveGaveUpAdvice()}`)
  }
  return lines.join('\n')
}
