import { PLUGIN_HOST_API } from '../../../../shared/plugins/workers/plugin-host-api'
import { PluginHostCallError } from './plugin-host-call-scope'
import type { PluginHostServices } from './plugin-host-method-bindings'
import {
  bind,
  type BoundPluginHostMethod,
  type PluginHostMethodContext
} from './plugin-host-method-bind'
import { pluginRuntimeFailure } from './plugin-host-runtime-call'
import {
  pluginTerminalScreenUnavailable,
  readPluginTerminalScreen,
  subscribePluginTerminal,
  unsubscribePluginTerminal,
  type PluginTerminalOutputSource
} from './plugin-terminal-streams'

const api = PLUGIN_HOST_API

function outputSource(services: PluginHostServices): PluginTerminalOutputSource {
  if (!services.terminalOutput) {
    throw new PluginHostCallError('unavailable', 'this Orca host cannot read terminal output')
  }
  return services.terminalOutput
}

/** The live PTY a terminal id names, refused as `terminal.read` refuses it. */
function livePty(source: PluginTerminalOutputSource, terminalId: string): string {
  let ptyId: string | null
  try {
    ptyId = source.ptyFor(terminalId)
  } catch (error) {
    throw pluginRuntimeFailure(error)
  }
  if (!ptyId) {
    throw pluginRuntimeFailure(new Error('terminal_not_found'))
  }
  return ptyId
}

function streamChannel(ctx: PluginHostMethodContext) {
  if (!ctx.scope.terminalStreams) {
    throw new PluginHostCallError('unavailable', 'only a running worker can stream a terminal')
  }
  return ctx.scope.terminalStreams
}

export const PLUGIN_TERMINAL_STREAM_HANDLERS = {
  'terminal.snapshot': bind(api['terminal.snapshot'], async ({ terminalId }, { services }) => {
    const source = outputSource(services)
    const screen = await readPluginTerminalScreen(source, livePty(source, terminalId))
    if (!screen) {
      throw pluginTerminalScreenUnavailable()
    }
    return { ansi: screen.ansi, cols: screen.cols, rows: screen.rows }
  }),
  'terminal.subscribe': bind(api['terminal.subscribe'], async ({ terminalId }, ctx) => {
    const channel = streamChannel(ctx)
    const source = outputSource(ctx.services)
    const ptyId = livePty(source, terminalId)
    await subscribePluginTerminal({ source, channel, terminalId, ptyId, scope: ctx.scope })
    return { ok: true as const }
  }),
  'terminal.unsubscribe': bind(api['terminal.unsubscribe'], async ({ terminalId }, ctx) => {
    unsubscribePluginTerminal(streamChannel(ctx), terminalId)
    return { ok: true as const }
  })
} satisfies Record<string, BoundPluginHostMethod>
