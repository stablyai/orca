import type { BotHomeFilesystem } from './bot-home'
import { resolvePhysicalRoot } from './bot-home-physical-containment'

const underlyingFilesystem = new WeakMap<BotHomeFilesystem, BotHomeFilesystem>()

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
      withRoot(p, (t, r) => (base.readTextInRoot ? base.readTextInRoot(t, r) : base.readText(t))),
    readBytes: (p) =>
      withRoot(p, (t, r) =>
        base.readBytesInRoot ? base.readBytesInRoot(t, r) : base.readBytes(t)
      ),
    listNames: (p) =>
      withRoot(p, (t, r) =>
        base.listNamesInRoot ? base.listNamesInRoot(t, r) : base.listNames(t)
      ),
    statFile: (p) =>
      withRoot(p, (t, r) => (base.statFileInRoot ? base.statFileInRoot(t, r) : base.statFile(t))),
    writeBytes: (p, b) =>
      withRoot(p, (t, r) =>
        base.writeBytesInRoot ? base.writeBytesInRoot(t, b, r) : base.writeBytes(t, b)
      ),
    replaceBytes: (p, b) =>
      withRoot(p, (t, r) =>
        base.writeBytesInRoot ? base.writeBytesInRoot(t, b, r) : base.replaceBytes(t, b)
      ),
    writeText: (p, x, o) =>
      withRoot(p, (t, r) =>
        base.writeTextInRoot ? base.writeTextInRoot(t, x, r, o) : base.writeText(t, x, o)
      ),
    replaceText: (p, e, x) =>
      withRoot(p, (t, r) =>
        base.replaceTextInRoot ? base.replaceTextInRoot(t, e, x, r) : base.replaceText(t, e, x)
      ),
    reserveDirectory: (p) =>
      withRoot(p, (t, r) =>
        base.reserveDirectoryInRoot ? base.reserveDirectoryInRoot(t, r) : base.reserveDirectory(t)
      ),
    makeDirectory: (p) =>
      withRoot(p, (t, r) =>
        base.makeDirectoryInRoot ? base.makeDirectoryInRoot(t, r) : base.makeDirectory(t)
      ),
    removeTree: (p) =>
      withRoot(p, (t, r) =>
        base.removeTreeInRoot ? base.removeTreeInRoot(t, r) : base.removeTree(t)
      ),
    resolveContainedPath: base.resolveContainedPath
  }
  underlyingFilesystem.set(wrapped, base)
  return wrapped
}
