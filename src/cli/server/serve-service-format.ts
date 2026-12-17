import {
  resolveInvokedCliCommand,
  withInvokedCliCommandInNextStep
} from '../orchestration/recovery/runtime-compatibility'
import { SERVE_GAVE_UP_ADVICE } from '../runtime/serve/supervision/serve-supervisor-brake'
import type { ServeServiceStatus } from './serve-service'

function wouldWrite(path: unknown, content: unknown): string {
  return `Would write ${String(path)}:\n\n${String(content)}`
}

export function formatServeServiceInstall(result: Record<string, unknown>): string {
  if (result.dryRun) {
    const script = result.launchScript
    return typeof script === 'object' && script !== null && 'path' in script && 'content' in script
      ? `${wouldWrite(result.unitPath, result.content)}\n${wouldWrite(script.path, script.content)}`
      : wouldWrite(result.unitPath, result.content)
  }
  const lines = [
    `Installed ${String(result.name)} (${String(result.manager)}) at ${String(result.unitPath)}.`
  ]
  if (result.logPath) {
    lines.push(`Log: ${String(result.logPath)}`)
  }
  for (const note of Array.isArray(result.notes) ? result.notes : []) {
    lines.push(`Note: ${String(note)}`)
  }
  if (result.linger === 'no') {
    lines.push(
      'Note: lingering is off for this user, so the service stops when you log out. Run `loginctl enable-linger` to keep it running.'
    )
  }
  const cli = resolveInvokedCliCommand()
  lines.push(
    `The service prints no pairing link. While it runs, pair a client with \`${cli} pair\`, or a phone with \`${cli} pair --mobile\`.`
  )
  return lines.join('\n')
}

export function formatServeServiceStatus(status: ServeServiceStatus): string {
  if (!status.installed && status.verdict !== 'live') {
    return `${status.name} is not installed. Run \`${resolveInvokedCliCommand()} serve service install\`.`
  }
  const lines = [
    `${status.name} (${status.manager}): ${status.verdict}${status.pid ? `, pid ${status.pid}` : ''} — ${status.detail}`,
    `Unit: ${status.unitPath}${status.installed ? '' : ' (missing)'}`
  ]
  if (status.gaveUp) {
    lines.push(`Gave up: ${status.gaveUp} ${withInvokedCliCommandInNextStep(SERVE_GAVE_UP_ADVICE)}`)
  }
  return lines.join('\n')
}
