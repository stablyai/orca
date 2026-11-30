import { app } from 'electron'

/** Appends one V8 flag to the process-wide js-flags; set before ready so newly spawned isolates inherit it. */
export function appendRendererJsFlag(flag: string): void {
  const existing = app.commandLine.getSwitchValue('js-flags')
  // A second appendSwitch keeps the first value, so replace the switch to make the combined flags reach renderers.
  app.commandLine.removeSwitch('js-flags')
  app.commandLine.appendSwitch('js-flags', existing ? `${existing} ${flag}` : flag)
}

// Electron splits js-flags on commas and V8 on spaces; V8 treats `_` and `-` alike, ignores leading dashes and
// accepts `no` with or without a separator, so compare normalized names, not substrings.
function v8FlagName(token: string): string {
  return token.replace(/^-+/, '').split('=')[0]!.replaceAll('_', '-')
}

/** True when a js-flags value sets `name` or its `no-` form, in any spelling V8 accepts. */
export function jsFlagsSet(jsFlags: string, name: string): boolean {
  const wanted = v8FlagName(name)
  return jsFlags.split(/[\s,]+/).some((token) => {
    const flag = v8FlagName(token)
    return flag === wanted || flag === `no-${wanted}` || flag === `no${wanted}`
  })
}

export function hasRendererJsFlag(name: string): boolean {
  return jsFlagsSet(app.commandLine.getSwitchValue('js-flags'), name)
}
