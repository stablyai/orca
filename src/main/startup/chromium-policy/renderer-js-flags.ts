import { app } from 'electron'

/** Appends one V8 flag to the process-wide js-flags; set before ready so newly spawned isolates inherit it. */
export function appendRendererJsFlag(flag: string): void {
  const existing = app.commandLine.getSwitchValue('js-flags')
  app.commandLine.appendSwitch('js-flags', existing ? `${existing} ${flag}` : flag)
}

export function hasRendererJsFlag(name: string): boolean {
  return app.commandLine.getSwitchValue('js-flags').includes(name)
}
