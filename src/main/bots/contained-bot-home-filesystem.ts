import type { BotHomeFilesystem } from './bot-home'
import { resolvePhysicalRoot } from './bot-home-physical-containment'

const underlyingFilesystem = new WeakMap<BotHomeFilesystem, BotHomeFilesystem>()
let defaultPhysicalFs: BotHomeFilesystem | null = null

/** Registers the default physical adapter so caller method overrides skip default `*InRoot` delegation. */
export function registerDefaultPhysicalBotHomeFilesystem(fs: BotHomeFilesystem): void {
  defaultPhysicalFs = fs
}

function shouldDelegateInRoot(
  base: BotHomeFilesystem,
  inRootKey: keyof BotHomeFilesystem,
  plainKeys: readonly (keyof BotHomeFilesystem)[]
): boolean {
  if (!base[inRootKey]) {
    return false
  }
  if (!defaultPhysicalFs) {
    return true
  }
  const defaultFs = defaultPhysicalFs
  const plainOverridden = plainKeys.some((key) => base[key] !== defaultFs[key])
  return !plainOverridden || base[inRootKey] !== defaultFs[inRootKey]
}

/** Scopes a `BotHomeFilesystem` to `root` without double-wrapping when passed an already-contained adapter. */
export function containedBotHomeFilesystem(
  fs: BotHomeFilesystem,
  root: string | (() => string)
): BotHomeFilesystem {
  const base = underlyingFilesystem.get(fs) ?? fs
  if (!base.resolveContainedPath) {
    return base
  }
  const readRoot = typeof root === 'function' ? root : () => root
  const withRoot = async <T>(
    path: string,
    fn: (realTarget: string, realRoot: string) => Promise<T>
  ): Promise<T> => {
    const currentRoot = readRoot()
    const realRoot = await resolvePhysicalRoot(currentRoot)
    return fn(await base.resolveContainedPath!(currentRoot, path), realRoot)
  }
  const wrapped: BotHomeFilesystem = {
    readText: (p) =>
      withRoot(p, (t, r) =>
        base.readTextInRoot && shouldDelegateInRoot(base, 'readTextInRoot', ['readText'])
          ? base.readTextInRoot(t, r)
          : base.readText(t)
      ),
    readBytes: (p) =>
      withRoot(p, (t, r) =>
        base.readBytesInRoot && shouldDelegateInRoot(base, 'readBytesInRoot', ['readBytes'])
          ? base.readBytesInRoot(t, r)
          : base.readBytes(t)
      ),
    listNames: (p) =>
      withRoot(p, (t, r) =>
        base.listNamesInRoot && shouldDelegateInRoot(base, 'listNamesInRoot', ['listNames'])
          ? base.listNamesInRoot(t, r)
          : base.listNames(t)
      ),
    statFile: (p) =>
      withRoot(p, (t, r) =>
        base.statFileInRoot && shouldDelegateInRoot(base, 'statFileInRoot', ['statFile'])
          ? base.statFileInRoot(t, r)
          : base.statFile(t)
      ),
    writeBytes: (p, b) =>
      withRoot(p, (t, r) =>
        base.writeBytesInRoot && shouldDelegateInRoot(base, 'writeBytesInRoot', ['writeBytes'])
          ? base.writeBytesInRoot(t, b, r)
          : base.writeBytes(t, b)
      ),
    replaceBytes: (p, b) =>
      withRoot(p, (t, r) =>
        base.writeBytesInRoot &&
        shouldDelegateInRoot(base, 'writeBytesInRoot', ['replaceBytes', 'writeBytes'])
          ? base.writeBytesInRoot(t, b, r)
          : base.replaceBytes(t, b)
      ),
    writeText: (p, x, o) =>
      withRoot(p, (t, r) =>
        base.writeTextInRoot && shouldDelegateInRoot(base, 'writeTextInRoot', ['writeText'])
          ? base.writeTextInRoot(t, x, r, o)
          : base.writeText(t, x, o)
      ),
    replaceText: (p, e, x) =>
      withRoot(p, (t, r) =>
        base.replaceTextInRoot && shouldDelegateInRoot(base, 'replaceTextInRoot', ['replaceText'])
          ? base.replaceTextInRoot(t, e, x, r)
          : base.replaceText(t, e, x)
      ),
    reserveDirectory: (p) =>
      withRoot(p, (t, r) =>
        base.reserveDirectoryInRoot &&
        shouldDelegateInRoot(base, 'reserveDirectoryInRoot', ['reserveDirectory'])
          ? base.reserveDirectoryInRoot(t, r)
          : base.reserveDirectory(t)
      ),
    makeDirectory: (p) =>
      withRoot(p, (t, r) =>
        base.makeDirectoryInRoot &&
        shouldDelegateInRoot(base, 'makeDirectoryInRoot', ['makeDirectory'])
          ? base.makeDirectoryInRoot(t, r)
          : base.makeDirectory(t)
      ),
    removeTree: (p) =>
      withRoot(p, (t, r) =>
        base.removeTreeInRoot && shouldDelegateInRoot(base, 'removeTreeInRoot', ['removeTree'])
          ? base.removeTreeInRoot(t, r)
          : base.removeTree(t)
      ),
    resolveContainedPath: base.resolveContainedPath
  }
  underlyingFilesystem.set(wrapped, base)
  return wrapped
}
