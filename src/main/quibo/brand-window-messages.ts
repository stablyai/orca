import type { App, IpcMain, WebContents } from 'electron'
import { brandDisplayText } from '../../shared/quibo/display-text'

/** Answers whose text a component prints as is, without the shared error readers. */
const SHOWN_ANSWERS = new Set([
  'aiVault:listSessions',
  'browser:identity:get',
  'browser:identity:set',
  'browser:session:importCookies',
  'browser:session:importCookiesForClientHost',
  'browser:session:importDataFromBrowser',
  'browser:session:importFromBrowser',
  'browser:session:importFromBrowserForClientHost',
  'browser:session:refreshCookies',
  'cli:getInstallStatus',
  'cli:getWslInstallStatus',
  'cli:install',
  'cli:installWsl',
  'cli:remove',
  'cli:removeWsl',
  'gitlab:listMRs',
  'googleSetup:watchDownloads',
  'orcaProfiles:authStatus',
  'orcaProfiles:connectCurrent',
  'orcaProfiles:refreshAuth',
  'orcaUninstall:commitPlan',
  'orcaUninstall:getPlan',
  'orcaUninstall:runStep',
  'plainSsh:open',
  'runtimeEnvironments:reclaimOrcadStaleLock',
  'ssh:connect',
  'ssh:getState',
  'updater:getStatus',
  'workspacePorts:scan',
  'wslHosts:add',
  'wslHosts:getStatuses',
  'wslMove:preview',
  'wslMove:start'
])

const SHOWN_PUSHES = new Set([
  'ssh:state-changed',
  'updater:status',
  'wslHosts:addProgress',
  'wslHosts:statusChanged'
])

/** The same for runtime methods the window calls, on this computer or a remote host. */
const RUNTIME_CALLS = new Set(['runtime:call', 'runtimeEnvironments:call'])
const SHOWN_RUNTIME_RESULTS = new Set([
  'agentCliUpdate.run',
  'aiVault.listSessions',
  'automation.list',
  'automation.runs',
  'automation.show',
  'bots.tools.connect',
  'bots.tools.list',
  'bots.tools.problems',
  'bots.tools.signIn.wait',
  'browser.identity.get',
  'browser.identity.set',
  'browser.profileImportFromBrowser',
  'browser.profileImportSitesFromBrowser',
  'browser.profileRefreshCookies',
  'gitlab.listMRs',
  'google.signIn.start',
  'google.signIn.wait',
  'google.status',
  'mcpServers.connect',
  'mcpServers.details',
  'mcpServers.list',
  'mcpServers.problems',
  'mcpServers.signIn.wait',
  'orcaAccount.signIn.start',
  'orcaAccount.signIn.wait',
  'orcaAccount.status',
  'pairing.pairedDesktop.createMobileOffer',
  'workspacePorts.scan',
  'workspacePorts.scanHost'
])

/** Thousands of sessions beside a few issues: only the issues are walked. */
const SESSION_LISTS = new Set(['aiVault:listSessions', 'aiVault.listSessions'])

const TEXT_FIELDS = new Set([
  'detail',
  'error',
  'guidance',
  'message',
  'output',
  'reason',
  'reasons',
  'setupMessage'
])
const MAX_DEPTH = 8

function brandField(key: string, value: unknown, depth: number): unknown {
  if (typeof value === 'string') {
    return TEXT_FIELDS.has(key) ? brandDisplayText(value) : value
  }
  if (Array.isArray(value)) {
    return mapChanged(value, (item) => brandField(key, item, depth + 1))
  }
  return brandShownFields(value, depth + 1)
}

function mapChanged(items: unknown[], brand: (item: unknown) => unknown): unknown[] {
  const branded = items.map(brand)
  return branded.some((item, index) => item !== items[index]) ? branded : items
}

/** A copy with its message fields branded; `value` itself, which main may keep and compare, never changes. */
export function brandShownFields(value: unknown, depth = 0): unknown {
  if (value === null || typeof value !== 'object' || depth > MAX_DEPTH) {
    return value
  }
  if (Array.isArray(value)) {
    return mapChanged(value, (item) => brandShownFields(item, depth + 1))
  }
  const prototype: unknown = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    return value
  }
  let branded: Record<string, unknown> | null = null
  for (const [key, field] of Object.entries(value)) {
    const next = brandField(key, field, depth)
    if (next !== field) {
      branded ??= { ...value }
      branded[key] = next
    }
  }
  return branded ?? value
}

function brandAnswer(name: string, answer: unknown): unknown {
  if (!SESSION_LISTS.has(name)) {
    return brandShownFields(answer)
  }
  return answer && typeof answer === 'object' && 'issues' in answer
    ? { ...answer, issues: brandShownFields(answer.issues) }
    : answer
}

function brandRuntimeAnswer(args: unknown, answer: unknown): unknown {
  const method = args && typeof args === 'object' && 'method' in args ? args.method : undefined
  if (
    typeof method !== 'string' ||
    !SHOWN_RUNTIME_RESULTS.has(method) ||
    !answer ||
    typeof answer !== 'object' ||
    !('result' in answer)
  ) {
    return answer
  }
  const result = brandAnswer(method, answer.result)
  return result === answer.result ? answer : { ...answer, result }
}

function brandPushes(contents: WebContents): void {
  const send = contents.send
  contents.send = function (channel, ...args) {
    send.call(
      contents,
      channel,
      ...(SHOWN_PUSHES.has(channel) ? args.map((arg) => brandShownFields(arg)) : args)
    )
  }
}

/** Puts "Quibo" in messages as they leave for a window. Install before any handler registers. */
export function installBrandedWindowMessages(app: App, ipcMain: IpcMain): void {
  const handle = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = (channel, listener) => {
    if (RUNTIME_CALLS.has(channel)) {
      handle(channel, async (event, ...args) =>
        brandRuntimeAnswer(args[0], await listener(event, ...args))
      )
    } else if (SHOWN_ANSWERS.has(channel)) {
      handle(channel, async (event, ...args) =>
        brandAnswer(channel, await listener(event, ...args))
      )
    } else {
      handle(channel, listener)
    }
  }
  app.on('browser-window-created', (_event, window) => brandPushes(window.webContents))
}
