import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { promisify } from 'node:util'

// Plain-Node/Bun entry code: runs in the plugin host process, so no Electron imports.

type ArgsTransform = (args: readonly unknown[]) => unknown[]

export type InstallPluginWorkerWindowsHideOptions = {
  platform?: NodeJS.Platform
  childProcessModule?: object
  bunRuntime?: object | null
  syncEsmExports?: () => void
}

const patchedTargets = new WeakSet<object>()

function isPlainOptionsObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function withDefaultWindowsHide(options: unknown): unknown {
  if (!isPlainOptionsObject(options) || options.windowsHide !== undefined) {
    return options
  }
  // Preserve prototype chain and non-enumerable own properties (e.g. Bun.spawn({ cmd }) options).
  const descriptors = Object.getOwnPropertyDescriptors(options)
  descriptors.windowsHide = {
    value: true,
    writable: true,
    enumerable: true,
    configurable: true
  }
  return Object.create(Object.getPrototypeOf(options), descriptors)
}

function withOptionsAt(args: readonly unknown[], index: number): unknown[] {
  const next = [...args]
  if (index >= next.length || next[index] === undefined || next[index] === null) {
    next[index] = { windowsHide: true }
    return next
  }
  if (isPlainOptionsObject(next[index])) {
    next[index] = withDefaultWindowsHide(next[index])
  }
  return next
}

export function withSpawnWindowsHideArgs(
  args: readonly unknown[],
  allowNullOptions = false
): unknown[] {
  if (args.length === 0) {
    return []
  }
  if (args.length === 1) {
    return [args[0], { windowsHide: true }]
  }
  if (Array.isArray(args[1]) || args[1] === undefined || args[1] === null) {
    if (args.length < 3 || args[2] === undefined || (allowNullOptions && args[2] === null)) {
      return [args[0], args[1], { windowsHide: true }, ...args.slice(3)]
    }
    return isPlainOptionsObject(args[2]) ? withOptionsAt(args, 2) : [...args]
  }
  return isPlainOptionsObject(args[1]) ? withOptionsAt(args, 1) : [...args]
}

export function withExecWindowsHideArgs(
  args: readonly unknown[],
  allowCallback: boolean
): unknown[] {
  if (args.length === 0) {
    return []
  }
  if (args.length === 1) {
    return [args[0], { windowsHide: true }]
  }
  if (allowCallback && typeof args[1] === 'function') {
    return [args[0], { windowsHide: true }, args[1], ...args.slice(2)]
  }
  if (args[1] === undefined || args[1] === null || isPlainOptionsObject(args[1])) {
    return withOptionsAt(args, 1)
  }
  return [...args]
}

export function withExecFileWindowsHideArgs(
  args: readonly unknown[],
  allowCallback: boolean
): unknown[] {
  if (args.length === 0) {
    return []
  }
  if (args.length === 1) {
    return [args[0], { windowsHide: true }]
  }
  if (Array.isArray(args[1]) || args[1] === undefined || args[1] === null) {
    if (allowCallback && typeof args[2] === 'function') {
      return [args[0], args[1], { windowsHide: true }, args[2], ...args.slice(3)]
    }
    if (args.length < 3 || args[2] === undefined || args[2] === null) {
      return [args[0], args[1], { windowsHide: true }, ...args.slice(3)]
    }
    return isPlainOptionsObject(args[2]) ? withOptionsAt(args, 2) : [...args]
  }
  if (isPlainOptionsObject(args[1])) {
    return withOptionsAt(args, 1)
  }
  if (allowCallback && typeof args[1] === 'function') {
    return [args[0], { windowsHide: true }, args[1], ...args.slice(2)]
  }
  return [...args]
}

export function withBunSpawnWindowsHideArgs(args: readonly unknown[]): unknown[] {
  if (args.length === 0) {
    return []
  }
  if (Array.isArray(args[0])) {
    if (args.length < 2 || args[1] === undefined || args[1] === null) {
      return [args[0], { windowsHide: true }, ...args.slice(2)]
    }
    return isPlainOptionsObject(args[1]) ? withOptionsAt(args, 1) : [...args]
  }
  return isPlainOptionsObject(args[0]) ? withOptionsAt(args, 0) : [...args]
}

function withChildProcessSpawnWindowsHideArgs(args: readonly unknown[]): unknown[] {
  if (args.length === 0 || !isPlainOptionsObject(args[0])) {
    return [...args]
  }
  return [withDefaultWindowsHide(args[0]), ...args.slice(1)]
}

function wrapMethod(
  target: object,
  key: string,
  transformArgs: ArgsTransform,
  transformCustomPromisifyArgs?: ArgsTransform
): void {
  const descriptor = Object.getOwnPropertyDescriptor(target, key)
  const original: unknown = descriptor?.value
  if (!descriptor || !descriptor.writable || typeof original !== 'function') {
    return
  }
  const originalFn = original
  function wrapped(this: unknown, ...args: unknown[]): unknown {
    return Reflect.apply(originalFn, this, transformArgs(args))
  }
  if (transformCustomPromisifyArgs) {
    const customTransform = transformCustomPromisifyArgs
    const customDescriptor = Object.getOwnPropertyDescriptor(originalFn, promisify.custom)
    const customOriginal: unknown = customDescriptor?.value
    if (customDescriptor && typeof customOriginal === 'function') {
      const customOriginalFn = customOriginal
      function wrappedCustom(this: unknown, ...args: unknown[]): unknown {
        return Reflect.apply(customOriginalFn, this, customTransform(args))
      }
      Object.defineProperty(wrapped, promisify.custom, {
        ...customDescriptor,
        value: wrappedCustom
      })
    }
  }
  Object.defineProperty(target, key, { ...descriptor, value: wrapped })
}

function patchChildProcessModule(target: object): void {
  wrapMethod(target, 'spawn', (args) => withSpawnWindowsHideArgs(args, false))
  wrapMethod(target, 'spawnSync', (args) => withSpawnWindowsHideArgs(args, false))
  wrapMethod(target, 'fork', (args) => withSpawnWindowsHideArgs(args, true))
  wrapMethod(
    target,
    'exec',
    (args) => withExecWindowsHideArgs(args, true),
    (args) => withExecWindowsHideArgs(args, false)
  )
  wrapMethod(target, 'execSync', (args) => withExecWindowsHideArgs(args, false))
  wrapMethod(
    target,
    'execFile',
    (args) => withExecFileWindowsHideArgs(args, true),
    (args) => withExecFileWindowsHideArgs(args, false)
  )
  wrapMethod(target, 'execFileSync', (args) => withExecFileWindowsHideArgs(args, false))

  const ctorDescriptor = Object.getOwnPropertyDescriptor(target, 'ChildProcess')
  const ctor: unknown = ctorDescriptor?.value
  if (typeof ctor === 'function' && 'prototype' in ctor) {
    const proto: unknown = ctor.prototype
    if (typeof proto === 'object' && proto !== null) {
      wrapMethod(proto, 'spawn', withChildProcessSpawnWindowsHideArgs)
    }
  }
}

function readGlobalBunRuntime(): object | null {
  const bun: unknown = Reflect.get(globalThis, 'Bun')
  return typeof bun === 'object' && bun !== null ? bun : null
}

/**
 * Defaults `windowsHide: true` on child-process APIs inside Windows plugin workers so CLIs
 * launched by plugins do not flash a visible console window and pull Orca to the foreground.
 */
export function installPluginWorkerWindowsHideDefaults(
  options: InstallPluginWorkerWindowsHideOptions = {}
): boolean {
  if ((options.platform ?? process.platform) !== 'win32') {
    return false
  }
  const useDefaults = options.childProcessModule === undefined
  const cpTarget = options.childProcessModule ?? childProcess
  const bunTarget =
    options.bunRuntime !== undefined
      ? options.bunRuntime
      : useDefaults
        ? readGlobalBunRuntime()
        : null
  const syncEsmExports = options.syncEsmExports ?? (useDefaults ? syncBuiltinESMExports : undefined)

  let patched = false
  if (!patchedTargets.has(cpTarget)) {
    patchedTargets.add(cpTarget)
    patchChildProcessModule(cpTarget)
    syncEsmExports?.()
    patched = true
  }
  if (bunTarget !== null && !patchedTargets.has(bunTarget)) {
    patchedTargets.add(bunTarget)
    wrapMethod(bunTarget, 'spawn', withBunSpawnWindowsHideArgs)
    wrapMethod(bunTarget, 'spawnSync', withBunSpawnWindowsHideArgs)
    patched = true
  }
  return patched
}
